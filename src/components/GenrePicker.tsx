import React, { useMemo } from 'react';
import { CategoryPicker } from 'streamkit/ui/CategoryPicker.tsx';
import { DEFAULT_GENRES as genres, type Genre } from '../providers/catalogService';
import { hapticSelection, hapticLight } from '../services/hapticsService';

interface GenrePickerProps {
  open: boolean;
  selectedSlug?: string;
  onSelect: (genre: Genre) => void;
  onClose: () => void;
}

export const GenrePicker: React.FC<GenrePickerProps> = ({ open, selectedSlug, onSelect, onClose }) => {
  // The list is built in, so it is there on the first frame and the dialog's focus lands in it.
  const sections = useMemo(
    () => [{ items: genres.map(g => ({ key: g.slug, name: g.name })) }],
    []
  );

  return (
    <CategoryPicker
      open={open}
      sections={sections}
      selectedKey={selectedSlug}
      onSelect={slug => {
        const g = genres.find(x => x.slug === slug);
        if (g) {
          hapticSelection();
          onSelect(g);
        }
      }}
      onClose={() => {
        hapticLight();
        onClose();
      }}
    />
  );
};
