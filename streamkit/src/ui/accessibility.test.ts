// What a remote, keyboard or screen reader gets from the shared controls.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DownloadRow } from './DownloadControls.tsx';
import { ChoiceRow, SettingsRow, Switch } from './Settings.tsx';
import { HeroCarousel } from './HeroCarousel.tsx';
import { STORAGE_LIMITS, type QueueRecord } from '../core/downloadQueue.ts';

// Components under test use the classic JSX runtime when run by tsx.
(globalThis as { React?: typeof React }).React = React;
const none = () => undefined;

test('a finished download plays from a real button; an unfinished one has none', () => {
  const row = (state: string) => renderToStaticMarkup(h(DownloadRow, {
    record: { id: 'a', state, percent: 10, bytes: 1 } as unknown as QueueRecord, label: 'Episode 4',
    formatBytes: String, onPlay: none, onRetry: none, onPause: none, onResume: none, onDownloadNext: none, onDelete: none
  }));
  assert.match(row('completed'), /<button[^>]*aria-label="Play Episode 4[",]/);
  assert.doesNotMatch(row('paused'), /aria-label="Play Episode 4[",]/);
});

test('a settings row with a switch is the switch, and choices say which is on', () => {
  const html = renderToStaticMarkup(h(SettingsRow, { icon: null, title: 'Vibration', onClick: none, trailing: h(Switch, { on: true, label: 'Vibration' }) }));
  assert.match(html, /role="switch" aria-checked="true" tabindex="0"/);
  assert.equal(html.match(/role="switch"/g)?.length, 1);
  const choice = renderToStaticMarkup(h(ChoiceRow<string>, { title: 'Audio', options: [{ id: 's', label: 'Sub' }, { id: 'd', label: 'Dub' }], value: 's', onSelect: none }));
  assert.match(choice, /aria-pressed="true"[^>]*>Sub</);
  assert.match(choice, /aria-pressed="false"[^>]*>Dub</);
});

test('only the featured slide on screen takes focus', () => {
  const slides = ['a', 'b', 'c'].map(key => ({ key, title: key, image: '', chips: [], saved: false }));
  const html = renderToStaticMarkup(h(HeroCarousel, { slides, rankLabel: 'Trending', primaryLabel: 'Watch', onPrimary: none, onToggleSaved: none }));
  assert.equal(html.match(/class="hero-actions"[^>]* inert=""/g)?.length, 2);
});

test('a storage limit of zero reads as no limit', () => {
  assert.equal(STORAGE_LIMITS[0].label, 'No limit');
});
