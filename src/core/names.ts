/** Two-word names for machines nobody has named yet. */
const FIRST = (
  'copper brass amber velvet quiet nimble rusty silver crooked gentle wandering sleepy ' +
  'brisk hollow polished drowsy lucky humble striped tidy stubborn gilded mossy restless ' +
  'patient painted salted wooden curious faithful windy borrowed'
).split(' ');
const SECOND = (
  'heron tram lantern otter kettle orchard harbour beetle thimble anchor sparrow teapot ' +
  'compass walnut ferry button magpie bellows carousel pigeon marrow cricket umbrella piston ' +
  'lighthouse badger clover pocket station whistle turnip almanac'
).split(' ');

export function randomSeed(random: (n: number) => number): string {
  return `${FIRST[random(FIRST.length)]} ${SECOND[random(SECOND.length)]} ${random(1000)}`;
}

/** "copper heron 412" becomes "Copper Heron 412" on the name plate. */
export function displayName(seed: string): string {
  return seed.replace(/(^|\s)(\p{Ll})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase());
}
