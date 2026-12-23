// Rail.tsx - A titled row that scrolls sideways, and the wide "continue watching" card.
import React, { useRef } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { FadeImage } from './FadeImage.tsx';
import { posterRect } from '../core/sharedTransition.ts';

interface RailSectionProps {
  title: string;
  onSeeAll?: () => void;
  /** Small text at the end of the title line. */
  aside?: string;
  className?: string;
  children: React.ReactNode;
  ref?: React.Ref<HTMLElement>;
}

export const RailSection: React.FC<RailSectionProps> = ({ title, onSeeAll, aside, className, children, ref }) => (
  <section ref={ref} className={`rail-section${className ? ` ${className}` : ''}`}>
    <div className="rail-head">
      <h2>{title}</h2>
      {aside && <span className="rail-aside">{aside}</span>}
      {onSeeAll && (
        <button onClick={onSeeAll} className="interactive rail-all" aria-label={`See all ${title}`}>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      )}
    </div>
    <div className="rail">{children}</div>
  </section>
);

export const RailSkeleton: React.FC<{ width: number; count?: number }> = ({ width, count = 5 }) => (
  <>{Array.from({ length: count }, (_, i) => <div key={i} className="skeleton tile-skeleton" style={{ flex: `0 0 ${width}px` }} />)}</>
);

interface ResumeCardProps {
  title: string;
  meta: string;
  /** 0 to 100 */
  percent: number;
  image: React.ImgHTMLAttributes<HTMLImageElement>;
  label: string;
  onOpen: (rect?: DOMRect) => void;
  onRemove?: () => void;
  onImageLoad?: () => void;
}

/** Artwork with its title and progress on it. */
export const ResumeCard: React.FC<ResumeCardProps> = ({ title, meta, percent, image, label, onOpen, onRemove, onImageLoad }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const open = () => onOpen(ref.current ? posterRect(ref.current) : undefined);
  return (
    <div className="resume-card tile">
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        aria-label={label}
        className="resume-open"
        onClick={open}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
      >
        <FadeImage {...image} alt="" loading="lazy" onLoad={onImageLoad} />
        <div className="resume-copy">
          <h3>{title}</h3>
          <p>{meta}</p>
        </div>
        <div className="resume-progress"><i style={{ transform: `scaleX(${Math.max(0, Math.min(100, percent)) / 100})` }} /></div>
      </div>
      {onRemove && (
        <button onClick={onRemove} className="interactive resume-remove" aria-label={`Remove ${title} from Continue Watching`}>
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
};
