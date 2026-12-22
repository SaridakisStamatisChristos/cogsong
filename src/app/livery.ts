/** Six paint jobs. The page takes its colours from the machine. */
export interface Livery {
  name: string;
  wall: string;
  ink: string;
  paint: string;
  /** Text on `paint`. */
  onPaint: string;
  marble: string;
  swirl: string;
  metal: string;
  metalDark: string;
  wood: string;
  woodDark: string;
  /** Strength of shadows on the wall. */
  shade: number;
}

export const LIVERIES: readonly Livery[] = [
  {
    name: 'Pistachio',
    wall: '#c3d9b6',
    ink: '#1b2e22',
    paint: '#2a6152',
    onPaint: '#f3f8ee',
    marble: '#d42a3f',
    swirl: '#ffd3c9',
    metal: '#d9ab4a',
    metalDark: '#8a6320',
    wood: '#d99e63',
    woodDark: '#8d5a2c',
    shade: 0.2,
  },
  {
    name: 'Sky enamel',
    wall: '#a9cbe0',
    ink: '#12253a',
    paint: '#1d4f82',
    onPaint: '#f2f8fd',
    marble: '#f0a400',
    swirl: '#fff3cf',
    metal: '#d8dfe4',
    metalDark: '#6c7c88',
    wood: '#c98a56',
    woodDark: '#7d4c26',
    shade: 0.2,
  },
  {
    name: 'Plum',
    wall: '#5a2947',
    ink: '#fdeaf2',
    paint: '#eba4ba',
    onPaint: '#3c1530',
    marble: '#6fe0d0',
    swirl: '#ffffff',
    metal: '#e2b45c',
    metalDark: '#8f6424',
    wood: '#e0a877',
    woodDark: '#8c5732',
    shade: 0.34,
  },
  {
    name: 'Butter',
    wall: '#f1cf69',
    ink: '#37210a',
    paint: '#b8392c',
    onPaint: '#fff6e2',
    marble: '#1f52a8',
    swirl: '#cfe3ff',
    metal: '#dfe3e2',
    metalDark: '#7b8280',
    wood: '#b9723c',
    woodDark: '#6f3d18',
    shade: 0.2,
  },
  {
    name: 'Petrol',
    wall: '#134147',
    ink: '#e9f5f1',
    paint: '#e3c58d',
    onPaint: '#21302b',
    marble: '#ff7d5a',
    swirl: '#ffe6d8',
    metal: '#d3a24a',
    metalDark: '#7d5a1f',
    wood: '#cf9361',
    woodDark: '#7e4e2a',
    shade: 0.36,
  },
  {
    name: 'Lilac',
    wall: '#c8bde4',
    ink: '#281c47',
    paint: '#54439a',
    onPaint: '#f7f4ff',
    marble: '#ee5a12',
    swirl: '#ffe3ce',
    metal: '#dcb25a',
    metalDark: '#8b6526',
    wood: '#d59d6d',
    woodDark: '#875531',
    shade: 0.2,
  },
];
