// SettingsScreen.tsx - Laid out like CineStream's and Mangapill's: Appearance, Playback, Downloads,
// Haptic Feedback, Data, About (with updates), then the diagnostic blocks under Advanced.
import React, { useEffect, useState, useRef } from 'react';
import {
  PlayCircle, SkipForward, Rewind, Captions,
  Info, Bookmark, Clock, Loader2, Vibrate, Droplets,
  RefreshCw, DownloadCloud, Bug, Upload, Download, ChevronRight, Wind, ThumbsDown, Activity, ShieldCheck, AlertTriangle, ChevronDown, Wifi
} from 'lucide-react';
import { getReduceMotion, setReduceMotion } from 'streamkit/core/motion.ts';
import { clearDismissed, getDismissed } from 'streamkit/core/dismissed.ts';
import { NOT_INTERESTED_KEY } from '../services/suggestionPrefs';
import { checkForUpdate, installUpdate, openUpdate } from '../services/updateService';
import { SettingsSection, SettingsRow, ChoiceRow, Switch, RowValue, SettingsNote, UpdateRows, AdvancedSettings } from 'streamkit/ui/Settings.tsx';
import { ServerCard } from '../components/ServerCard';
import { getDownloadSettings, setDownloadSettings } from '../services/downloadService';
import { STORAGE_LIMITS } from 'streamkit/core/downloadQueue.ts';
import {
  getUserPreferences, saveUserPreferences, clearWatchHistory, clearBookmarks, subscribeLibraryChanges,
  getWatchHistory, getBookmarks, exportBackup, importBackup,
  type UserPreferences
} from '../services/historyService';
import { Capacitor } from '@capacitor/core';
import { AccountAvatarButton } from '../components/AccountAvatarButton.tsx';
import { DownloadsPlugin } from '../plugins/downloadsPlugin';
import { THEME_OPTIONS, type ThemeMode } from '../services/themeService';
import { getGlassStyle, setGlassStyle } from '../services/glassService';
import { ConfirmModal } from 'streamkit/ui/ConfirmModal.tsx';
import {
  hapticToggle,
  hapticLight,
  hapticMedium,
  hapticSelection,
  hapticSuccess,
  hapticWarning,
  getHapticSettings,
  saveHapticSettings,
  type HapticIntensity
} from '../services/hapticsService';
import { SourceStatusList } from 'streamkit/ui/SourceStatusList.tsx';
import { readSourceStatus } from 'streamkit/core/sourceStatus.ts';
import { SOURCE_STATUS_KEY } from '../providers/aniCliCore';
import { clearRecentProblems, errorReportsOn, recentProblems, setErrorReportsOn } from '../services/errorReporter';

const QUALITIES = [
  { id: 'Auto', label: 'Auto' }, { id: '1080p', label: '1080p' }, { id: '720p', label: '720p' }, { id: '480p', label: '480p' }
] as const;
const AUTO_DOWNLOAD_OPTIONS = [{ id: '0', label: 'Off' }, { id: '1', label: '1' }, { id: '2', label: '2' }, { id: '3', label: '3' }] as const;
const DOWNLOAD_QUALITIES = [{ id: '1080', label: '1080p' }, { id: '720', label: '720p' }, { id: '480', label: '480p' }] as const;
const HAPTIC_LEVELS: readonly { id: HapticIntensity; label: string }[] = [
  { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }
];

interface SettingsScreenProps {
  // True while this tab is the visible one (tabs stay mounted when hidden).
  active: boolean;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({ active, theme, onChangeTheme }) => {
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [downloadSettings, setDownloadState] = useState(getDownloadSettings);
  const changeDownloads = (patch: { wifiOnly?: boolean; limitGb?: number }) => {
    void setDownloadSettings(patch);
    setDownloadState(getDownloadSettings());
  };
  const [historyCount, setHistoryCount] = useState<number>(0);
  const [bookmarkCount, setBookmarkCount] = useState<number>(0);
  const [haptics, setHaptics] = useState(getHapticSettings);
  const [glassClear, setGlassClear] = useState(() => getGlassStyle() === 'clear');
  const [reduceMotion, setReduceMotionState] = useState(getReduceMotion);
  const [notInterested, setNotInterested] = useState(() => getDismissed(NOT_INTERESTED_KEY).size);
  const [showSources, setShowSources] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [problems, setProblems] = useState(recentProblems);
  const [reports, setReports] = useState(errorReportsOn);
  const [clearing, setClearing] = useState<boolean>(false);
  const [confirmingClearHistory, setConfirmingClearHistory] = useState<boolean>(false);
  const [confirmingClearBookmarks, setConfirmingClearBookmarks] = useState<boolean>(false);

  // Settings and counts are re-read whenever the tab is opened, and when a sync changes them.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const load = () => {
      void Promise.all([getUserPreferences(), getWatchHistory(), getBookmarks()]).then(([p, history, bookmarks]) => {
        if (cancelled) return;
        setPrefs(p);
        setHistoryCount(history.length);
        setBookmarkCount(bookmarks.length);
      });
    };
    load();
    const unsubscribe = subscribeLibraryChanges(load);
    return () => { cancelled = true; unsubscribe(); };
  }, [active]);

  // Crash reporting & backup
  const [crashReport, setCrashReport] = useState<string | null>(null);
  const [crashCopied, setCrashCopied] = useState(false);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    DownloadsPlugin.getCrashReport().then(res => {
      if (res.report) setCrashReport(res.report);
    }).catch(() => {});
  }, []);

  const handleCopyClearCrash = async () => {
    if (!crashReport) return;
    try {
      await navigator.clipboard.writeText(crashReport);
      await DownloadsPlugin.clearCrashReport();
      setCrashReport(null);
      setCrashCopied(true);
      setTimeout(() => setCrashCopied(false), 3000);
    } catch {}
  };

  const handleExportBackup = async () => {
    try {
      const json = await exportBackup();
      const name = `anistream-backup-${new Date().toISOString().slice(0, 10)}.json`;
      if (Capacitor.isNativePlatform()) {
        // A file link clicked inside the app's WebView saves nothing: the file is written natively.
        const { location } = await DownloadsPlugin.saveTextFile({ name, text: json });
        setBackupStatus(`Backup saved to ${location}`);
      } else {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        URL.revokeObjectURL(url);
        setBackupStatus('Backup exported');
      }
      setTimeout(() => setBackupStatus(null), 6000);
    } catch (err) {
      setBackupStatus(`Export failed: ${err instanceof Error ? err.message : 'Error'}`);
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        await importBackup(text);
        const [h, b, p] = await Promise.all([getWatchHistory(), getBookmarks(), getUserPreferences()]);
        setHistoryCount(h.length);
        setBookmarkCount(b.length);
        setPrefs(p);
        setBackupStatus('Backup imported successfully');
        setTimeout(() => setBackupStatus(null), 3000);
      } catch (err: any) {
        setBackupStatus(`Import failed: ${err?.message || 'Invalid format'}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const updatePrefs = async (patch: Partial<UserPreferences>) => {
    setPrefs(prev => prev ? { ...prev, ...patch } : prev);
    await saveUserPreferences(patch);
  };

  const handleClearHistory = async () => {
    setConfirmingClearHistory(false);
    setClearing(true);
    await clearWatchHistory();
    setHistoryCount(0);
    setClearing(false);
    hapticSuccess();
  };

  const handleClearBookmarks = async () => {
    setConfirmingClearBookmarks(false);
    await clearBookmarks();
    setBookmarkCount(0);
    hapticSuccess();
  };

  if (!prefs) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Loader2 size={28} className="animate-spin" color="var(--accent-primary)" />
      </div>
    );
  }

  const toggle = (on: boolean, change: () => void) => () => { hapticToggle(!on); change(); };

  return (
    <div className="screen-scroll" style={{ paddingBottom: '108px' }}>
      <div className="screen-bar" style={{ justifyContent: 'space-between' }}>
        <h1 className="screen-title">Settings</h1>
        <AccountAvatarButton />
      </div>

      <div className="settings-body" style={{ padding: '20px 16px' }}>
        <SettingsSection title="Appearance">
          <ChoiceRow first title="Theme" options={THEME_OPTIONS} value={theme} onSelect={t => { hapticMedium(); onChangeTheme(t); }} />
          <SettingsRow
            icon={<Droplets size={18} />}
            title="Transparent Glass"
            hint="Bars, buttons and tiles turn see-through instead of blurred"
            onClick={toggle(glassClear, () => { const next = !glassClear; setGlassClear(next); setGlassStyle(next ? 'clear' : 'frosted'); })}
            trailing={<Switch on={glassClear} label="Transparent Glass" />}
          />
          <SettingsRow
            icon={<Wind size={18} />}
            title="Reduce Motion"
            hint="Screens and buttons change without animating"
            onClick={toggle(reduceMotion, () => { const next = !reduceMotion; setReduceMotionState(next); setReduceMotion(next); })}
            trailing={<Switch on={reduceMotion} label="Reduce Motion" />}
          />
        </SettingsSection>

        <SettingsSection title="Your server">
          <ServerCard />
        </SettingsSection>

        <SettingsSection title="Playback">
          <ChoiceRow
            first
            title="Default Audio"
            options={[{ id: 'sub', label: 'Subtitled' }, { id: 'dub', label: 'Dubbed' }] as const}
            value={prefs.defaultMode}
            onSelect={m => { hapticMedium(); updatePrefs({ defaultMode: m }); }}
          />
          <ChoiceRow
            title="Default Quality"
            options={QUALITIES}
            value={prefs.defaultQuality}
            onSelect={q => { hapticSelection(); updatePrefs({ defaultQuality: q }); }}
          />
          <SettingsRow
            icon={<Rewind size={18} />}
            title="Auto-Skip Intro"
            hint="Jump past the opening when it is known"
            onClick={toggle(prefs.autoSkipIntro, () => updatePrefs({ autoSkipIntro: !prefs.autoSkipIntro }))}
            trailing={<Switch on={prefs.autoSkipIntro} label="Auto-Skip Intro" />}
          />
          <SettingsRow
            icon={<SkipForward size={18} />}
            title="Autoplay Next Episode"
            hint="Continue to the next episode when one ends"
            onClick={toggle(prefs.autoPlayNext, () => updatePrefs({ autoPlayNext: !prefs.autoPlayNext }))}
            trailing={<Switch on={prefs.autoPlayNext} label="Autoplay Next Episode" />}
          />
          <SettingsRow
            icon={<Captions size={18} />}
            title="Subtitles"
            hint="Shown automatically when available"
            onClick={toggle(prefs.subtitlesEnabled !== false, () => updatePrefs({ subtitlesEnabled: prefs.subtitlesEnabled === false }))}
            trailing={<Switch on={prefs.subtitlesEnabled !== false} label="Subtitles" />}
          />
        </SettingsSection>

        <SettingsSection title="Downloads">
          <ChoiceRow
            first
            title="Download Quality"
            hint="Highest quality saved for offline viewing. Lower uses much less storage."
            options={DOWNLOAD_QUALITIES}
            value={prefs.downloadQuality || '720'}
            onSelect={q => { hapticSelection(); updatePrefs({ downloadQuality: q }); }}
          />
          <SettingsRow
            icon={<Wifi size={18} />}
            title="Download on Wi-Fi Only"
            hint="Every download waits for Wi-Fi instead of using mobile data"
            onClick={toggle(downloadSettings.wifiOnly, () => changeDownloads({ wifiOnly: !downloadSettings.wifiOnly }))}
            trailing={<Switch on={downloadSettings.wifiOnly} label="Download on Wi-Fi Only" />}
          />
          <ChoiceRow
            title="Storage Limit"
            hint="Downloads pause when they take up this much space"
            options={STORAGE_LIMITS}
            value={String(downloadSettings.limitGb)}
            onSelect={v => { hapticSelection(); changeDownloads({ limitGb: Number(v) }); }}
          />
          <ChoiceRow
            title="Auto-Download Next Episodes"
            hint="After half an episode, save the next ones so a binge or a flight is ready"
            options={AUTO_DOWNLOAD_OPTIONS}
            value={String(prefs.autoDownloadNext ?? 0)}
            onSelect={v => { hapticSelection(); updatePrefs({ autoDownloadNext: Number(v) }); }}
          />
          <SettingsRow
            icon={<DownloadCloud size={18} />}
            title="Auto-Download on Wi-Fi Only"
            hint="Never use mobile data for automatic downloads"
            onClick={toggle(prefs.autoDownloadWifiOnly !== false, () => updatePrefs({ autoDownloadWifiOnly: prefs.autoDownloadWifiOnly === false }))}
            trailing={<Switch on={prefs.autoDownloadWifiOnly !== false} label="Auto-Download on Wi-Fi Only" />}
          />
          <SettingsRow
            icon={<Download size={18} />}
            title="Delete After Watching"
            hint="Free the space once an episode is finished"
            onClick={toggle(!!prefs.deleteWatched, () => updatePrefs({ deleteWatched: !prefs.deleteWatched }))}
            trailing={<Switch on={!!prefs.deleteWatched} label="Delete After Watching" />}
          />
        </SettingsSection>

        <SettingsSection title="Haptic Feedback">
          <SettingsRow
            first
            icon={<Vibrate size={18} />}
            title="Vibration"
            hint="Short vibrations when you tap, switch or confirm"
            onClick={toggle(haptics.enabled, () => setHaptics(saveHapticSettings({ enabled: !haptics.enabled })))}
            trailing={<Switch on={haptics.enabled} label="Vibration" />}
          />
          <ChoiceRow
            title="Intensity"
            options={HAPTIC_LEVELS}
            value={haptics.intensity}
            disabled={!haptics.enabled}
            onSelect={level => { setHaptics(saveHapticSettings({ intensity: level })); hapticMedium(); }}
          />
        </SettingsSection>

        <SettingsSection title="Data">
          <SettingsRow
            first
            icon={<Download size={18} />}
            title="Export Backup"
            hint="Save history, bookmarks and settings to a file"
            onClick={() => { hapticSelection(); void handleExportBackup(); }}
            trailing={<ChevronRight size={16} color="var(--text-muted)" />}
          />
          <SettingsRow
            icon={<Upload size={18} />}
            title="Import Backup"
            hint="Restore from a saved backup file"
            onClick={() => { hapticSelection(); fileInputRef.current?.click(); }}
            trailing={<ChevronRight size={16} color="var(--text-muted)" />}
          />
          <SettingsRow
            icon={<ThumbsDown size={18} />}
            title="Not Interested"
            hint="Titles you asked never to be suggested; clear to see them again"
            disabled={notInterested === 0}
            onClick={() => { hapticSelection(); clearDismissed(NOT_INTERESTED_KEY); setNotInterested(0); }}
            trailing={<RowValue>{notInterested === 0 ? 'None' : `${notInterested} · Clear`}</RowValue>}
          />
          <SettingsRow
            danger
            icon={<Clock size={18} />}
            title="Clear Watch History"
            hint="Forgets where you stopped in every title"
            disabled={clearing || historyCount === 0}
            onClick={() => { hapticWarning(); setConfirmingClearHistory(true); }}
            trailing={<RowValue>{historyCount}</RowValue>}
          />
          <SettingsRow
            danger
            icon={<Bookmark size={18} />}
            title="Clear Bookmarks"
            hint="Removes every saved title"
            disabled={bookmarkCount === 0}
            onClick={() => { hapticWarning(); setConfirmingClearBookmarks(true); }}
            trailing={<RowValue>{bookmarkCount}</RowValue>}
          />
          {backupStatus && <SettingsNote>{backupStatus}</SettingsNote>}
          <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImportFile} />
        </SettingsSection>

        <SettingsSection title="Privacy">
          <SettingsRow
            first
            icon={<ShieldCheck size={18} />}
            title="Send Error Reports"
            hint="Tells the developer what failed, without titles or your account"
            onClick={toggle(reports, () => { setErrorReportsOn(!reports); setReports(!reports); })}
            trailing={<Switch on={reports} label="Send Error Reports" />}
          />
        </SettingsSection>

        <SettingsSection title="About">
          <SettingsRow
            first
            icon={<PlayCircle size={18} />}
            title="AniStream"
            hint="Anime streaming, powered by the ani-cli engine"
            trailing={<RowValue>v{__APP_VERSION__}</RowValue>}
          />
          <UpdateRows
            appName="AniStream"
            version={__APP_VERSION__}
            icon={<RefreshCw size={18} />}
            installIcon={<DownloadCloud size={16} />}
            check={() => checkForUpdate('dhawan9898/Anistream')}
            install={installUpdate}
            openInBrowser={openUpdate}
            onTap={hapticMedium}
          />
          <SettingsRow
            icon={<Info size={18} />}
            title="Disclaimer"
            hint="AniStream does not host any media. Everything is fetched from third-party sources."
          />
        </SettingsSection>

        <AdvancedSettings hint="Source status, recent problems and reports" onTap={hapticLight}>
          <SettingsSection title="Sources">
            <SettingsRow
              first
              icon={<Activity size={18} />}
              title="Source Status"
              hint="Which servers answered in the last day, and how fast"
              onClick={() => { hapticSelection(); setShowSources(v => !v); }}
              trailing={showSources ? <ChevronDown size={16} color="var(--text-muted)" /> : <ChevronRight size={16} color="var(--text-muted)" />}
            />
            {showSources && <SourceStatusList rows={readSourceStatus(SOURCE_STATUS_KEY)} />}
            <SettingsRow
              icon={<AlertTriangle size={18} />}
              title="Recent Problems"
              hint="What failed lately, kept on this device"
              onClick={() => { hapticSelection(); setProblems(recentProblems()); setShowProblems(v => !v); }}
              trailing={<RowValue>{problems.length === 0 ? 'None' : problems.length}</RowValue>}
            />
            {showProblems && (
              <div style={{ padding: '0 16px 14px' }}>
                {problems.length === 0 ? (
                  <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Nothing has gone wrong lately.</p>
                ) : (
                  <>
                    {problems.slice(0, 10).map(p => (
                      <div key={`${p.kind}-${p.at}`} style={{ padding: '6px 0', borderBottom: '1px solid var(--border-subtle)' }}>
                        <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{new Date(p.at).toLocaleString()} · {p.kind}{p.count > 1 ? ` · ${p.count}×` : ''}</div>
                        <div style={{ fontSize: '13px', color: 'var(--text-primary)', wordBreak: 'break-word' }}>{p.message}</div>
                      </div>
                    ))}
                    <button onClick={() => { hapticSelection(); clearRecentProblems(); setProblems([]); }} className="interactive glass-pill" style={{ marginTop: '10px', padding: '7px 14px', borderRadius: 'var(--radius-pill)', fontSize: '12px', fontWeight: 700, color: 'var(--text-secondary)' }}>
                      Clear
                    </button>
                  </>
                )}
              </div>
            )}
            {crashReport && (
              <SettingsRow
                danger
                icon={<Bug size={18} />}
                title={crashCopied ? 'Crash report copied' : 'Copy Last Crash Report'}
                hint="The app closed unexpectedly earlier. Copies what happened for the developer."
                onClick={() => void handleCopyClearCrash()}
              />
            )}
          </SettingsSection>
        </AdvancedSettings>

        <ConfirmModal
          open={confirmingClearHistory}
          title="Clear Watch History"
          message="Clear your entire watch history? This cannot be undone."
          confirmLabel="Clear"
          cancelLabel="Cancel"
          danger
          onConfirm={handleClearHistory}
          onCancel={() => setConfirmingClearHistory(false)}
        />
        <ConfirmModal
          open={confirmingClearBookmarks}
          title="Clear Bookmarks"
          message="Remove all saved bookmarks? This cannot be undone."
          confirmLabel="Clear"
          cancelLabel="Cancel"
          danger
          onConfirm={handleClearBookmarks}
          onCancel={() => setConfirmingClearBookmarks(false)}
        />
      </div>
    </div>
  );
};
