package com.anicli.stream;

import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.BaseAdapter;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

import androidx.core.content.res.ResourcesCompat;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * The player's panel: a list of choices that slides in at the right edge while the video stays in view.
 * One panel can hold several pages (More > Sleep timer) and tabs (Quality, Servers). It is a window of
 * its own, so a remote's focus cannot leave it and Back closes it, one page at a time.
 */
final class OptionSheet {
    /** What a page shows. `rows` is asked again after every pick, so marks and values stay true. */
    interface Rows {
        void fill(List<Row> into);
    }

    static final class Page {
        final String title;
        final Rows rows;
        String[] tabs;
        java.util.function.IntConsumer onTab;
        int tab;

        Page(String title, Rows rows) {
            this.title = title;
            this.rows = rows;
        }

        Page tabs(String[] names, int current, java.util.function.IntConsumer picked) {
            tabs = names;
            tab = current;
            onTab = picked;
            return this;
        }
    }

    static final class Row {
        final String label;
        String detail;
        String value;
        String image;       // episode picture
        String badge;       // drawn on it
        int icon;
        boolean chosen;
        boolean heading;    // a caption or note, not a choice
        boolean stays;      // picking it leaves the panel open
        Runnable onPick;
        Page opens;

        Row(String label, Runnable onPick) {
            this.label = label;
            this.onPick = onPick;
        }

        static Row heading(String text) {
            Row r = new Row(text, null);
            r.heading = true;
            return r;
        }

        static Row choice(String label, boolean chosen, Runnable onPick) {
            Row r = new Row(label, onPick);
            r.chosen = chosen;
            return r;
        }

        /** Label left, current value right; a pick moves on to the next value. */
        static Row setting(String label, String value, Runnable onPick) {
            Row r = new Row(label, onPick);
            r.value = value;
            r.stays = true;
            return r;
        }

        static Row link(int icon, String label, String value, Page page) {
            Row r = new Row(label, null);
            r.icon = icon;
            r.value = value;
            r.opens = page;
            return r;
        }

        Row detail(String text) {
            detail = text;
            return this;
        }

        Row stays() {
            stays = true;
            return this;
        }
    }

    interface Images {
        void load(String url, ImageView into);
    }

    private static final int MUTED = 0xFFB3B3BA;
    private static final int INK = 0xFF0B0B0D;

    private final PlayerScreen screen;
    private final Images images;
    private final Runnable onClosed;
    private final ArrayDeque<Page> pages = new ArrayDeque<>();
    private final List<Row> rows = new ArrayList<>();
    private final Typeface regular;
    private final Typeface strong;
    private Dialog dialog;
    private ListView list;
    private TextView title;
    private ImageView back;
    private LinearLayout tabBar;
    private final BaseAdapter adapter = new RowAdapter();

    OptionSheet(PlayerScreen screen, Images images, Runnable onClosed) {
        this.screen = screen;
        this.images = images;
        this.onClosed = onClosed;
        regular = ResourcesCompat.getFont(screen, R.font.outfit_regular);
        strong = ResourcesCompat.getFont(screen, R.font.outfit_semibold);
    }

    boolean isOpen() {
        return dialog != null;
    }

    void open(Page page) {
        // A window can't be added while the player is closing (BadTokenException).
        if (screen.isFinishing() || screen.isDestroyed()) return;
        if (dialog != null) drop();
        pages.push(page);
        build();
        show(true);
        dialog.show();
        Window window = dialog.getWindow();
        if (window != null) window.clearFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
        list.requestFocus();
    }

    void close() {
        if (dialog == null) return;
        drop();
        onClosed.run();
    }

    private void drop() {
        Dialog shown = dialog;
        dialog = null;
        pages.clear();
        rows.clear();
        shown.dismiss();
    }

    /** Something the page shows has changed (a stream arrived, a server was found). */
    void refresh() {
        if (dialog != null) show(false);
    }

    private void build() {
        dialog = new Dialog(screen) {
            @Override
            public void onBackPressed() {
                if (pages.size() > 1) up(); else dismiss();
            }
        };
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout root = new LinearLayout(screen);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundResource(R.drawable.player_sheet);
        int edge = screen.getResources().getDimensionPixelSize(R.dimen.player_edge_vertical);
        root.setPadding(dp(56), edge, screen.isTv() ? dp(40) : dp(12), 0);

        LinearLayout head = new LinearLayout(screen);
        head.setGravity(Gravity.CENTER_VERTICAL);
        back = iconButton(R.drawable.ic_back, "Back", v -> up());
        head.addView(back, new LinearLayout.LayoutParams(dp(48), dp(48)));
        title = new TextView(screen);
        title.setTypeface(ResourcesCompat.getFont(screen, R.font.unbounded_semibold));
        title.setTextColor(Color.WHITE);
        title.setTextSize(16);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        head.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        // A remote has its Back key; a finger gets a cross.
        if (!screen.isTv()) head.addView(iconButton(R.drawable.ic_close, "Close", v -> close()), new LinearLayout.LayoutParams(dp(48), dp(48)));
        root.addView(head, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(56)));

        tabBar = new LinearLayout(screen);
        tabBar.setPadding(dp(4), 0, 0, dp(6));
        root.addView(tabBar);

        list = new ListView(screen);
        list.setDivider(null);
        list.setVerticalScrollBarEnabled(false);
        list.setSelector(new ColorDrawable(Color.TRANSPARENT)); // the rows draw their own focus
        list.setItemsCanFocus(true);
        list.setClipToPadding(false);
        list.setPadding(0, 0, 0, dp(16));
        list.setAdapter(adapter);
        root.addView(list, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        dialog.setContentView(root);
        dialog.setCanceledOnTouchOutside(true);
        Window window = dialog.getWindow();
        if (window != null) {
            int width = screen.getResources().getDimensionPixelSize(R.dimen.player_sheet_width) + dp(56);
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.setLayout(Math.min(width, Math.round(screen.getResources().getDisplayMetrics().widthPixels * 0.9f)),
                    WindowManager.LayoutParams.MATCH_PARENT);
            window.setGravity(Gravity.END);
            window.setDimAmount(0f);
            window.setWindowAnimations(R.style.PlayerSheetMotion);
            // Shown without taking focus first, so the system bars don't come back over the player.
            window.setFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
            window.getDecorView().setPadding(0, 0, 0, 0);
            window.getDecorView().setSystemUiVisibility(screen.getWindow().getDecorView().getSystemUiVisibility());
        }
        dialog.setOnDismissListener(d -> {
            if (dialog != d) return; // closed from code
            dialog = null;
            pages.clear();
            rows.clear();
            onClosed.run();
        });
    }

    /** Fills the panel with the page on top; `fresh` also puts the list at the chosen row. */
    private void show(boolean fresh) {
        Page page = pages.peek();
        if (page == null) return;
        title.setText(page.title);
        back.setVisibility(pages.size() > 1 ? View.VISIBLE : View.GONE);
        title.setPadding(pages.size() > 1 ? 0 : dp(16), 0, dp(8), 0);
        showTabs(page);
        final int focused = fresh ? -1 : list.getFocusedChild() == null ? -1 : list.getPositionForView(list.getFocusedChild());
        rows.clear();
        page.rows.fill(rows);
        adapter.notifyDataSetChanged();
        if (!fresh) {
            // The rows are laid out again: the remote stays on the one it was on.
            if (focused >= 0) list.post(() -> focusRow(focused));
            return;
        }
        int at = -1;
        for (int i = 0; i < rows.size(); i++) {
            if (rows.get(i).heading) continue;
            if (at < 0) at = i;
            if (rows.get(i).chosen) { at = i; break; }
        }
        final int target = Math.max(0, at);
        list.setSelectionFromTop(target, target == 0 ? 0 : dp(72));
        list.post(() -> focusRow(target));
    }

    private void focusRow(int position) {
        if (dialog == null) return;
        View row = list.getChildAt(position - list.getFirstVisiblePosition());
        if (row != null && !row.isInTouchMode()) row.requestFocus();
    }

    private void showTabs(Page page) {
        if (page.tabs == null || page.tabs.length < 2) {
            tabBar.setVisibility(View.GONE);
            return;
        }
        tabBar.setVisibility(View.VISIBLE);
        boolean keepFocus = tabBar.hasFocus();
        tabBar.removeAllViews();
        for (int i = 0; i < page.tabs.length; i++) {
            final int index = i;
            final boolean on = i == page.tab;
            TextView tab = new TextView(screen);
            tab.setText(page.tabs[i]);
            tab.setTypeface(strong);
            tab.setTextSize(14);
            tab.setGravity(Gravity.CENTER);
            tab.setPadding(dp(16), 0, dp(16), 0);
            tab.setTextColor(on ? INK : Color.WHITE);
            tab.setSelected(on);
            tab.setClickable(true);
            tab.setFocusable(true);
            tab.setBackground(on ? pill(Color.WHITE, 0) : pill(0x1FFFFFFF, 0));
            tab.setOnFocusChangeListener((v, focused) ->
                    v.setBackground(on ? pill(Color.WHITE, focused ? 0xFF8E8E96 : 0) : pill(focused ? 0x66FFFFFF : 0x1FFFFFFF, focused ? Color.WHITE : 0)));
            tab.setOnClickListener(v -> {
                if (page.tab == index) return;
                page.tab = index;
                page.onTab.accept(index);
                show(true);
            });
            // 48dp to touch, a slimmer pill to look at.
            FrameLayout target = new FrameLayout(screen);
            target.setPadding(0, dp(4), dp(8), dp(4));
            target.addView(tab, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, dp(40)));
            tabBar.addView(target, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(48)));
            if (on && keepFocus) tab.requestFocus();
        }
    }

    private void up() {
        if (pages.size() < 2) return;
        pages.pop();
        show(true);
    }

    private void pick(Row row) {
        if (row.opens != null) {
            pages.push(row.opens);
            show(true);
            return;
        }
        if (row.onPick == null) return;
        if (!row.stays) {
            close();
            row.onPick.run();
            return;
        }
        row.onPick.run();
        show(false);
    }

    private GradientDrawable pill(int fill, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setCornerRadius(dp(24));
        d.setColor(fill);
        if (stroke != 0) d.setStroke(dp(2), stroke);
        return d;
    }

    private ImageView iconButton(int icon, String label, View.OnClickListener onClick) {
        ImageView button = new ImageView(screen);
        button.setImageResource(icon);
        button.setImageTintList(ResourcesCompat.getColorStateList(screen.getResources(), R.color.player_ink, null));
        button.setBackgroundResource(R.drawable.player_button);
        button.setPadding(dp(12), dp(12), dp(12), dp(12));
        button.setContentDescription(label);
        button.setFocusable(true);
        button.setOnClickListener(onClick);
        return button;
    }

    private int dp(float value) {
        return screen.dp(value);
    }

    private final class RowAdapter extends BaseAdapter {
        @Override public int getCount() { return rows.size(); }
        @Override public Object getItem(int i) { return rows.get(i); }
        @Override public long getItemId(int i) { return i; }
        @Override public boolean hasStableIds() { return true; }
        @Override public int getViewTypeCount() { return 3; }
        @Override public int getItemViewType(int i) { return rows.get(i).heading ? 0 : rows.get(i).image != null ? 2 : 1; }
        @Override public boolean areAllItemsEnabled() { return false; }
        @Override public boolean isEnabled(int i) { return !rows.get(i).heading; }

        @Override
        public View getView(int position, View reused, ViewGroup parent) {
            Row row = rows.get(position);
            if (row.heading) {
                TextView text = reused != null ? (TextView) reused : headingView();
                text.setText(row.label);
                return text;
            }
            RowView view = reused != null ? (RowView) reused : new RowView(row.image != null);
            view.bind(row);
            return view;
        }
    }

    private TextView headingView() {
        TextView text = new TextView(screen);
        text.setTypeface(regular);
        text.setTextColor(MUTED);
        text.setTextSize(13);
        text.setLineSpacing(dp(3), 1f);
        text.setPadding(dp(16), dp(14), dp(16), dp(6));
        return text;
    }

    /** One choice, at least 56dp high. The focused one is white with dark text. */
    private final class RowView extends LinearLayout {
        private final ImageView icon;
        private final TextView label;
        private final TextView detail;
        private final TextView value;
        private final ImageView mark;
        private final ImageView picture;
        private final TextView badge;
        private Row row;

        RowView(boolean withPicture) {
            super(screen);
            setGravity(Gravity.CENTER_VERTICAL);
            setMinimumHeight(dp(56));
            setPadding(withPicture ? dp(10) : dp(16), dp(8), dp(14), dp(8));
            setBackgroundResource(R.drawable.player_row);
            setFocusable(true);
            setClickable(true);
            setOnClickListener(v -> pick(row));
            setOnFocusChangeListener((v, focused) -> paint(focused));
            setLayoutParams(new ListView.LayoutParams(ListView.LayoutParams.MATCH_PARENT, ListView.LayoutParams.WRAP_CONTENT));

            icon = new ImageView(screen);
            LayoutParams iconAt = new LayoutParams(dp(24), dp(24));
            iconAt.setMarginEnd(dp(16));
            addView(icon, iconAt);

            if (withPicture) {
                FrameLayout frame = new FrameLayout(screen);
                GradientDrawable box = new GradientDrawable();
                box.setCornerRadius(dp(10));
                box.setColor(0xFF232327);
                frame.setBackground(box);
                frame.setClipToOutline(true);
                picture = new ImageView(screen);
                picture.setScaleType(ImageView.ScaleType.CENTER_CROP);
                frame.addView(picture, new FrameLayout.LayoutParams(dp(128), dp(72)));
                badge = new TextView(screen);
                badge.setTypeface(strong);
                badge.setTextColor(Color.WHITE);
                badge.setTextSize(13);
                badge.setPadding(dp(8), dp(2), dp(8), dp(2));
                GradientDrawable dark = new GradientDrawable();
                dark.setCornerRadius(dp(8));
                dark.setColor(0xCC0B0B0D);
                badge.setBackground(dark);
                FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT,
                        FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.START);
                at.setMargins(dp(6), 0, 0, dp(6));
                frame.addView(badge, at);
                LayoutParams frameAt = new LayoutParams(dp(128), dp(72));
                frameAt.setMarginEnd(dp(14));
                addView(frame, frameAt);
            } else {
                picture = null;
                badge = null;
            }

            LinearLayout words = new LinearLayout(screen);
            words.setOrientation(VERTICAL);
            label = new TextView(screen);
            label.setTextSize(16);
            label.setMaxLines(2);
            label.setEllipsize(TextUtils.TruncateAt.END);
            words.addView(label);
            detail = new TextView(screen);
            detail.setTypeface(regular);
            detail.setTextSize(13);
            detail.setMaxLines(2);
            detail.setEllipsize(TextUtils.TruncateAt.END);
            detail.setPadding(0, dp(2), 0, 0);
            words.addView(detail);
            addView(words, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f));

            value = new TextView(screen);
            value.setTypeface(regular);
            value.setTextSize(15);
            value.setSingleLine(true);
            value.setPadding(dp(12), 0, 0, 0);
            addView(value);
            mark = new ImageView(screen);
            LayoutParams markAt = new LayoutParams(dp(22), dp(22));
            markAt.setMarginStart(dp(8));
            addView(mark, markAt);
        }

        void bind(Row next) {
            row = next;
            icon.setVisibility(row.icon != 0 ? VISIBLE : GONE);
            if (row.icon != 0) icon.setImageResource(row.icon);
            label.setText(row.label);
            label.setTypeface(row.chosen || row.icon != 0 || row.value != null || picture != null ? strong : regular);
            detail.setVisibility(row.detail != null && !row.detail.isEmpty() ? VISIBLE : GONE);
            detail.setText(row.detail);
            value.setVisibility(row.value != null ? VISIBLE : GONE);
            value.setText(row.value);
            mark.setVisibility(row.chosen || row.opens != null ? VISIBLE : GONE);
            mark.setImageResource(row.opens != null ? R.drawable.ic_chevron : R.drawable.ic_check);
            if (picture != null) {
                images.load(row.image, picture);
                badge.setText(row.badge);
            }
            // Read out as one sentence, with the state.
            StringBuilder spoken = new StringBuilder(row.label);
            if (row.value != null) spoken.append(", ").append(row.value);
            if (row.chosen) spoken.append(", chosen");
            setContentDescription(spoken);
            paint(isFocused());
        }

        private void paint(boolean focused) {
            if (row == null) return;
            boolean dim = !row.chosen && row.icon == 0 && row.value == null && picture == null;
            label.setTextColor(focused ? INK : dim ? 0xFFD1D1D6 : Color.WHITE);
            detail.setTextColor(focused ? 0xFF4A4A50 : MUTED);
            value.setTextColor(focused ? 0xFF4A4A50 : MUTED);
            android.content.res.ColorStateList tint = android.content.res.ColorStateList.valueOf(focused ? INK : Color.WHITE);
            icon.setImageTintList(tint);
            mark.setImageTintList(tint);
        }
    }
}
