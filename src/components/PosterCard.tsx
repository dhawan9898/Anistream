// PosterCard.tsx - An AniStream title as a poster tile (rails, genre pages, More Like This).
import React, { memo } from 'react';
import type { AnimeItem } from '../providers/aniCliCore';
import { PosterTile } from 'streamkit/ui/PosterTile.tsx';
import { hapticMedium } from '../services/hapticsService';
import { openPreview } from '../services/previewService';

interface PosterCardProps {
  anime: AnimeItem;
  // Receives the card's anime and where its poster is, so the title page can fly it into place.
  onSelect?: (anime: AnimeItem, rect?: DOMRect) => void;
  // Fixed width for use inside a horizontal rail; omit to fill a grid cell.
  width?: number;
  // Small caption under the poster (e.g. "Season 2").
  caption?: string;
  highlighted?: boolean;
  badge?: string;
}

export const PosterCard: React.FC<PosterCardProps> = memo(({ anime, onSelect, width, caption, highlighted, badge }) => (
  <PosterTile
    title={anime.title}
    image={anime.poster ? { src: anime.poster } : undefined}
    width={width}
    caption={caption || (width ? undefined : anime.title)}
    // Nearly everything is a TV series, so only the exceptions (Movie, OVA, Special) are labelled.
    badge={badge || (anime.type && anime.type !== 'TV' ? anime.type : undefined)}
    note={anime.dubCount ? 'Sub | Dub' : anime.subCount ? 'Sub' : undefined}
    highlighted={highlighted}
    onSelect={rect => onSelect?.(anime, rect)}
    onPreview={() => openPreview(anime)}
    onPress={hapticMedium}
  />
));
