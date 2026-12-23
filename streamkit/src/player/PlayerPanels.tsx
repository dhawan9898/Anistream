// The panels both web players have: speed, episodes and More (with the sleep timer). Audio and
// quality differ between the apps, so each app fills a SidePanel of its own for those.
import React, { useState } from 'react';
import { Moon, Scan } from 'lucide-react';
import { SidePanel, PanelRow } from './SidePanel.tsx';
import { PLAYBACK_SPEEDS } from './playerUtils.ts';
import { SLEEP_END, SLEEP_MINUTES, SLEEP_OFF } from './sleepTimer.ts';
import type { PlayerEpisode } from './types.ts';

export const SpeedPanel: React.FC<{ rate: number; onChange: (rate: number) => void; onClose: () => void }> = ({ rate, onChange, onClose }) => (
  <SidePanel title="Speed" onClose={onClose}>
    {PLAYBACK_SPEEDS.map(r => (
      <PanelRow key={r} label={r === 1 ? 'Normal' : `${r}x`} checked={r === rate} onClick={() => onChange(r)} />
    ))}
  </SidePanel>
);

const isPlainName = (title: string) => !/^episode\s*\d+$/i.test(title);

interface EpisodePanelProps<E extends PlayerEpisode> {
  episodes: E[];
  currentId: string;
  // Not called for the episode that is already playing.
  onSelect: (episode: E) => void;
  onClose: () => void;
}

export function EpisodePanel<E extends PlayerEpisode>({ episodes, currentId, onSelect, onClose }: EpisodePanelProps<E>) {
  return (
    <SidePanel title="Episodes" onClose={onClose}>
      {episodes.map(ep => {
        const current = ep.id === currentId;
        const name = ep.title && isPlainName(ep.title) ? ep.title : '';
        return (
          <PanelRow
            key={ep.id}
            // With a picture the number sits on it; without, it leads the name.
            label={!name ? `Episode ${ep.number}` : ep.thumbnail ? name : `${ep.number}. ${name}`}
            detail={ep.synopsis}
            thumbnail={ep.thumbnail}
            number={ep.number}
            checked={current}
            current={current}
            onClick={() => (current ? onClose() : onSelect(ep))}
          />
        );
      })}
    </SidePanel>
  );
}

interface MorePanelProps {
  /** SLEEP_OFF, SLEEP_END or the minutes picked. */
  sleep: number;
  sleepLabel: string;
  onSleep: (choice: number) => void;
  /** No episodes: the timer's "end" is the end of the film. */
  isFilm: boolean;
  /** Only where the player can change it. */
  pictureSize?: { label: string; onNext: () => void };
  /** Open on the sleep timer (from its badge). */
  startOnSleep?: boolean;
  onClose: () => void;
}

export const MorePanel: React.FC<MorePanelProps> = ({ sleep, sleepLabel, onSleep, isFilm, pictureSize, startOnSleep, onClose }) => {
  const [onTimer, setOnTimer] = useState(!!startOnSleep);
  const pick = (choice: number) => { onSleep(choice); onClose(); };
  // Keyed so focus moves into the new list.
  return onTimer ? (
    <SidePanel key="sleep" title="Sleep timer" onClose={onClose}>
      <PanelRow label="Off" checked={sleep === SLEEP_OFF} onClick={() => pick(SLEEP_OFF)} />
      <PanelRow label={isFilm ? 'When this film ends' : 'After this episode'} checked={sleep === SLEEP_END} onClick={() => pick(SLEEP_END)} />
      {SLEEP_MINUTES.map(m => <PanelRow key={m} label={`${m} minutes`} checked={sleep === m} onClick={() => pick(m)} />)}
    </SidePanel>
  ) : (
    <SidePanel key="more" title="More" onClose={onClose}>
      <PanelRow icon={<Moon size={22} />} label="Sleep timer" value={sleepLabel || 'Off'} more onClick={() => setOnTimer(true)} />
      {pictureSize && <PanelRow icon={<Scan size={22} />} label="Picture size" value={pictureSize.label} onClick={pictureSize.onNext} />}
    </SidePanel>
  );
};
