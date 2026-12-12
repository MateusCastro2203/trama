import type { Avatar as AvatarKind } from '../../../src/registry/avatars.ts';

/**
 * The face of a bot: a celestial body. The drawing is a little larger than
 * its box so rings and tails can pass the edge. Decoration: the name next to
 * it says who it is.
 */
export function Avatar(props: { kind: AvatarKind; size?: 'sm' | 'md' | 'lg' }) {
  const size = props.size ?? 'md';
  return (
    <span className={`av${size === 'md' ? '' : ` ${size}`}`} data-avatar={props.kind} aria-hidden="true">
      <svg className="body" viewBox="0 0 96 96">
        <use href={`#av-${props.kind}`} />
      </svg>
    </span>
  );
}

/** A conversation with several bots. */
export function GroupAvatar(props: { size?: 'sm' | 'md' }) {
  return (
    <span className={`av group${props.size === 'sm' ? ' sm' : ''}`} aria-hidden="true">
      <svg className="ico" viewBox="0 0 24 24">
        <circle cx="9" cy="9" r="3.2" />
        <circle cx="17" cy="10" r="2.4" />
        <path d="M3 19c.6-3 3-4.5 6-4.5s5.400 1.500 6 4.500M15.500 14.800c2.600-.2 4.600 1 5.300 3.700" />
      </svg>
    </span>
  );
}
