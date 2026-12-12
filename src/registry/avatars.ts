// The face of a bot in the window: one of eight celestial bodies.
// This file must stay free of Node imports: the window bundles it too.

export const AVATARS = ['ringed', 'moon', 'ocean', 'sun', 'ice', 'rust', 'comet', 'pulsar'] as const;
export type Avatar = (typeof AVATARS)[number];

/** The ringed giant is the face of the main bot: it is chosen, never handed out by lot. */
const DRAWN = AVATARS.filter((kind) => kind !== 'ringed');

export function isAvatar(value: unknown): value is Avatar {
  return (AVATARS as readonly unknown[]).includes(value);
}

/**
 * The avatar a bot shows. One that was chosen wins; a bot with none (every
 * bot made before avatars existed) gets one from its id, the same every time,
 * so nothing has to be written to disk for old bots to have a face.
 */
export function avatarOf(bot: { id: string; avatar?: Avatar | undefined }): Avatar {
  if (isAvatar(bot.avatar)) return bot.avatar;
  // FNV-1a: small, stable, spreads short ids well.
  let hash = 0x811c9dc5;
  for (let i = 0; i < bot.id.length; i += 1) {
    hash ^= bot.id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return DRAWN[(hash >>> 0) % DRAWN.length]!;
}
