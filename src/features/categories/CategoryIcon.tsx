import Feather from '@expo/vector-icons/Feather';
import React from 'react';
import { theme } from '../../ui/theme';
import type { FeatherName } from './icons';

export function CategoryIcon({ name, color = theme.color.ink2, size = 22 }: { name: string; color?: string; size?: number }) {
  return <Feather name={name as FeatherName} size={size} color={color} />;
}
