import React from 'react';
import { View } from 'react-native';
import { defaultLook } from '../../domain/categoryLooks';
import { theme } from '../theme';
import { CategoryIcon } from '../../features/categories/CategoryIcon';

/** A filled circle in the category colour with a white icon. Null icon/colour fall back to the default look. */
export function CategoryBadge({
  icon,
  color,
  size = 32,
  name,
  groupName = null,
}: {
  icon: string | null;
  color: string | null;
  size?: 32 | 44;
  name: string;
  groupName?: string | null;
}) {
  const look = defaultLook(name, groupName);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color ?? look.color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <CategoryIcon name={icon ?? look.icon} color={theme.color.onSwatch} size={Math.round(size * 0.5)} />
    </View>
  );
}
