// The player's own message when a video does not play: one plain sentence, what to do first in white,
// and up to two other ways on. Same words and buttons as the native player (PlayerScreen.showProblem).
import React from 'react';
import { ArrowLeft } from 'lucide-react';
import './player.css';

export const PlayerPill: React.FC<{ onClick: () => void; first?: boolean; children: React.ReactNode }> = ({ onClick, first, children }) => (
  <button onClick={onClick} autoFocus={first} className={`interactive player-pill ${first ? 'is-first' : ''}`}>
    {children}
  </button>
);

/** `children`: the PlayerPills. */
export const PlayerMessage: React.FC<{ text: string; onBack: () => void; art?: string; children: React.ReactNode }> = ({ text, onBack, art, children }) => (
  <div className="player-message" role="alert" onClick={e => e.stopPropagation()}>
    {art && <img className="player-message-art" src={art} alt="" />}
    <button onClick={onBack} className="interactive nf-icon-btn player-message-back" aria-label="Back">
      <ArrowLeft size={26} />
    </button>
    <p>{text}</p>
    <div className="player-message-actions">{children}</div>
  </div>
);
