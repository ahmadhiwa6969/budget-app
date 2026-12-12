import { defaultLook } from '../../src/domain/categoryLooks';
import { STARTER_CATEGORIES, SYSTEM_CATEGORIES } from '../../src/domain/starterCategories';
import { CATEGORY_ICONS } from '../../src/features/categories/icons';
import { theme } from '../../src/ui/theme';

describe('defaultLook', () => {
  it('every starter and system category gets a non-fallback icon', () => {
    for (const g of STARTER_CATEGORIES)
      for (const c of g.categories) {
        const look = defaultLook(c, g.group);
        expect(look.icon).not.toBe('tag');
        expect(CATEGORY_ICONS).toContain(look.icon);
        expect(theme.categoryColors).toContain(look.color);
      }
    for (const c of SYSTEM_CATEGORIES) expect(defaultLook(c.name, c.group).icon).not.toBe('tag');
  });
  it("unknown name → group fallback; unknown group → 'tag'", () => {
    expect(defaultLook('Lent to Sam', 'Money owed').icon).toBe('user');
    expect(defaultLook('Whatever', 'Bills').icon).toBe('home');
    expect(defaultLook('Whatever', 'Nope').icon).toBe('tag');
    expect(defaultLook('Whatever', null).icon).toBe('tag');
    expect(theme.categoryColors).toContain(defaultLook('x', 'Nope').color);
  });
  it('shares a colour within a group', () => {
    expect(defaultLook('Rent', 'Bills').color).toBe(defaultLook('Water', 'Bills').color);
  });
  it('deterministic', () => {
    expect(defaultLook('Zed', 'Pets')).toEqual(defaultLook('Zed', 'Pets'));
  });
});
