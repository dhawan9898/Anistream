// The web player's controls, shared by both apps and laid out like the native player: top row, the
// three transport buttons, the seek bar with one row of actions, and the Skip / Next pills.
import React from 'react';
import {
  ArrowLeft, Ellipsis, Hd, Layers, Lock, Maximize, MessageSquare, Minimize, Moon, Pause,
  PictureInPicture2, Play, RotateCcw, RotateCw, Scan, SkipForward, Gauge
} from 'lucide-react';
import { formatTime } from './playerUtils.ts';
import './player.css';

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

interface PlayerControlsProps {
  visible: boolean;
  title: string;
  subtitle: string;
  onBack: () => void;
  /** Keyboard or remote focus moved onto a control: they must not fade out under it. */
  onFocus: () => void;
  sleepLabel: string;
  onSleep: () => void;
  /** Only where the player can change it. */
  pictureSize?: { label: string; onNext: () => void };
  onPip?: () => void;
  onLock: () => void;
  isFullscreen: boolean;
  onFullscreen: () => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSeekBy: (seconds: number) => void;
  currentTime: number;
  duration: number;
  buffered: number;
  onSeek: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onEpisodes?: () => void;
  onAudio: () => void;
  quality: string;
  onQuality: () => void;
  speed: number;
  onSpeed: () => void;
  onMore: () => void;
  onNext?: () => void;
}

interface ActionProps {
  name: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  kind: string;
}

// The name stays on the button when a narrow screen hides the label.
const Action: React.FC<ActionProps> = ({ name, label, icon, onClick, kind }) => (
  <button className={`interactive nf-action nf-action-${kind}`} aria-label={name} title={name} onClick={onClick}>
    {icon}
    <span aria-hidden="true">{label}</span>
  </button>
);

export const PlayerControls: React.FC<PlayerControlsProps> = p => {
  const hidden = p.visible ? '' : 'nf-hidden';
  const playedPct = p.duration > 0 ? (p.currentTime / p.duration) * 100 : 0;
  const bufferedPct = p.duration > 0 ? (p.buffered / p.duration) * 100 : 0;
  const time = `${formatTime(p.currentTime)} / ${formatTime(p.duration)}`;

  return (
    <>
      <div className={`nf-shade ${hidden}`} />
      <div className={`nf-top ${hidden}`} onClick={stop} onFocus={p.onFocus}>
        <button onClick={p.onBack} className="interactive nf-icon-btn" aria-label="Back">
          <ArrowLeft size={26} />
        </button>
        <div className="nf-title">
          <span className="nf-title-main">{p.title}</span>
          <span className="nf-title-sub">{p.subtitle}</span>
        </div>
        {p.sleepLabel && (
          <button onClick={p.onSleep} className="interactive nf-icon-btn nf-sleep" aria-label={`Sleep timer, ${p.sleepLabel}`}>
            <Moon size={22} />
            <span>{p.sleepLabel}</span>
          </button>
        )}
        {p.pictureSize && (
          <button onClick={p.pictureSize.onNext} className="interactive nf-icon-btn nf-picture-size" aria-label={`Picture size: ${p.pictureSize.label}`}>
            <Scan size={22} />
          </button>
        )}
        {p.onPip && (
          <button onClick={p.onPip} className="interactive nf-icon-btn" aria-label="Picture in picture">
            <PictureInPicture2 size={22} />
          </button>
        )}
        <button onClick={p.onLock} className="interactive nf-icon-btn" aria-label="Lock screen">
          <Lock size={22} />
        </button>
        <button onClick={p.onFullscreen} className="interactive nf-icon-btn" aria-label="Fullscreen">
          {p.isFullscreen ? <Minimize size={22} /> : <Maximize size={22} />}
        </button>
      </div>

      <div className={`nf-center ${hidden}`} onClick={stop} onFocus={p.onFocus}>
        <button onClick={() => p.onSeekBy(-10)} className="interactive nf-icon-btn" aria-label="Back 10 seconds">
          <span className="nf-seek-icon"><RotateCcw size={44} strokeWidth={1.8} /><span>10</span></span>
        </button>
        <button onClick={p.onTogglePlay} className="interactive nf-icon-btn nf-play" aria-label={p.isPlaying ? 'Pause' : 'Play'}>
          {p.isPlaying
            ? <Pause size={58} fill="currentColor" strokeWidth={0} />
            : <Play size={58} fill="currentColor" strokeWidth={0} />}
        </button>
        <button onClick={() => p.onSeekBy(10)} className="interactive nf-icon-btn" aria-label="Forward 10 seconds">
          <span className="nf-seek-icon"><RotateCw size={44} strokeWidth={1.8} /><span>10</span></span>
        </button>
      </div>

      <div className={`nf-bottom ${hidden}`} onClick={stop} onTouchStart={stop} onTouchMove={stop} onFocus={p.onFocus}>
        <div className="nf-seek-row">
          <div className="nf-seek">
            <div className="nf-seek-track" />
            <div className="nf-seek-buffered" style={{ width: `${bufferedPct}%` }} />
            <div className="nf-seek-played" style={{ width: `${playedPct}%` }} />
            <div className="nf-seek-thumb" style={{ left: `${playedPct}%` }} />
            <input type="range" min={0} max={p.duration || 0} step={0.1} value={p.currentTime} onChange={p.onSeek} aria-label="Seek" aria-valuetext={time} />
          </div>
          <span className="nf-time">{time}</span>
        </div>
        <div className="nf-actions">
          {p.onEpisodes && <Action kind="episodes" name="Episodes" label="Episodes" icon={<Layers size={22} />} onClick={p.onEpisodes} />}
          <Action kind="audio" name="Audio & subtitles" label="Audio & subtitles" icon={<MessageSquare size={22} />} onClick={p.onAudio} />
          <Action kind="quality" name={`Quality: ${p.quality}`} label={p.quality} icon={<Hd size={22} />} onClick={p.onQuality} />
          <Action kind="speed" name={`Speed: ${p.speed}x`} label={`${p.speed}x`} icon={<Gauge size={22} />} onClick={p.onSpeed} />
          <Action kind="more" name="More" label="More" icon={<Ellipsis size={22} />} onClick={p.onMore} />
          {p.onNext && <Action kind="next" name="Next episode" label="Next episode" icon={<SkipForward size={22} />} onClick={p.onNext} />}
        </div>
      </div>
    </>
  );
};

interface PlayerPillsProps {
  introSkipped: boolean;
  onSkipIntro?: () => void;
  onSkipOutro?: () => void;
  onWatchCredits?: () => void;
  /** `progress` 0..1 fills the button while it counts down. */
  next?: { progress: number; onClick: () => void };
}

/** Bottom right, above the bar: reachable with the controls hidden too. */
export const CornerPills: React.FC<PlayerPillsProps> = ({ introSkipped, onSkipIntro, onSkipOutro, onWatchCredits, next }) => (
  <div className="nf-corner" onClick={stop}>
    {introSkipped && <div className="nf-skip" role="status">Intro skipped</div>}
    {onSkipIntro && <button onClick={onSkipIntro} className="interactive nf-skip">Skip Intro</button>}
    {onSkipOutro && <button onClick={onSkipOutro} className="interactive nf-skip">Skip Outro</button>}
    {onWatchCredits && <button onClick={onWatchCredits} className="interactive nf-skip">Watch Credits</button>}
    {next && (
      <button onClick={next.onClick} className="interactive nf-skip nf-next">
        <span className="nf-next-fill" style={{ transform: `scaleX(${next.progress})` }} />
        <Play size={16} fill="currentColor" strokeWidth={0} />
        <span>Next Episode</span>
      </button>
    )}
  </div>
);
