/**
 * Playable characters for the pre-game select screen. DOM-free pure data (+ SVG strings), so the tests can validate it.
 *
 * Setting: autumn 1998, the back wall of The Copper Relay, a neighbourhood dive bar. Regulars call "next" by setting a
 * quarter on the corner of the glass. Everything here must be period-correct: pagers, quarters, cassette tapes, 56K.
 *
 * Portraits come from the art pack (`art.img`, a full-length portrait; `art.face`, a square face crop for the cards;
 * `art.bust`, the close-up used on the dossier and the READY slam), all in public/art/. The inline SVG (`art.svg`) is the
 * fallback if an image fails to load, so the screen never has a hole in it. To use different artwork, point these three
 * fields at your own files.
 */

export interface Callouts {
  /** DMD text when the game starts. */
  launch: string;
  /** DMD text when the combo catches fire (DIAL-UP OVERCLOCK). */
  combo: string;
  /** DMD text on the tilt warning. */
  tilt: string;
}

export interface Character {
  id: string;
  /** Short first name used on the select cards. */
  card: string;
  name: string;
  /** Big slanted callsign. */
  handle: string;
  /** Default 3-letter arcade tag (high-score initials). */
  tag: string;
  role: string;
  age: number;
  /** Signature colours: `color` is the main accent, `color2` the secondary. */
  color: string;
  color2: string;
  intro: string;
  bio: string;
  /** Flavor stats out of 5. Purely cosmetic: they never change the physics or the scoring. */
  stats: { precision: number; nudge: number; tempo: number };
  callouts: Callouts;
  art: { svg: (uid: string, view?: string) => string; img?: string; face?: string; bust?: string };
}

/** What the game core needs to know about the current player. */
export interface PlayerProfile {
  id: string;
  handle: string;
  tag: string;
  color: string;
  callouts: Callouts;
}

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const FULL = '0 0 100 120';

/** Marco "Dialtone" Reyes: faded flannel, work-boot tough, pager on the chest pocket, electric 56K cyan rim light. */
function marcoSvg(u: string, view = FULL): string {
  return `<svg ${NS} viewBox="${view}" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Portrait of Marco Reyes">
<defs>
<linearGradient id="${u}bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b2233"/><stop offset="1" stop-color="#04060f"/></linearGradient>
<radialGradient id="${u}halo" cx=".5" cy=".42" r=".62"><stop offset="0" stop-color="#19f0ff" stop-opacity=".5"/><stop offset="1" stop-color="#19f0ff" stop-opacity="0"/></radialGradient>
<linearGradient id="${u}skin" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#e3a77c"/><stop offset=".55" stop-color="#b97b57"/><stop offset="1" stop-color="#6e4234"/></linearGradient>
<linearGradient id="${u}neck" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#a86d4d"/><stop offset="1" stop-color="#4d2d28"/></linearGradient>
<pattern id="${u}plaid" width="9" height="9" patternUnits="userSpaceOnUse"><rect width="9" height="9" fill="#2c2748"/><rect width="4.5" height="9" fill="#b0304f" opacity=".38"/><rect width="9" height="4.5" fill="#b0304f" opacity=".38"/><path d="M0 4.5H9M4.5 0V9" stroke="#19f0ff" stroke-opacity=".16" stroke-width=".5"/></pattern>
</defs>
<rect width="100" height="120" fill="url(#${u}bg)"/>
<circle cx="50" cy="50" r="46" fill="url(#${u}halo)"/>
<g stroke="#19f0ff" stroke-opacity=".08" stroke-width=".6">${Array.from({ length: 30 }, (_, i) => `<path d="M0 ${i * 4 + 2}H100"/>`).join('')}</g>
<g fill="none" stroke="#19f0ff" stroke-opacity=".35" stroke-width=".8"><path d="M4 22q6-8 12 0t12 0t12 0"/><path d="M62 16q6-8 12 0t12 0"/></g>
<path d="M2 120C4 98 20 90 38 85L62 85C80 90 96 98 98 120Z" fill="url(#${u}plaid)"/>
<path d="M38 85L50 104L62 85L57 83L50 92L43 83Z" fill="#d8d3c6"/>
<path d="M38 85L30 94L42 106L50 104ZM62 85L70 94L58 106L50 104Z" fill="#241f3c" stroke="#19f0ff" stroke-opacity=".5" stroke-width=".6"/>
<path d="M50 104V120" stroke="#0b0a18" stroke-width="1.4"/>
<path d="M42 70V86Q50 96 58 86V70Z" fill="url(#${u}neck)"/>
<path d="M33 45C32 29 40 20 50 20C61 20 68 29 67 45C66 59 59 71 50 73C41 71 34 59 33 45Z" fill="url(#${u}skin)"/>
<path d="M33.5 47C30 46 30 53 34 54ZM66.5 47C70 46 70 53 66 54Z" fill="#a8694a"/>
<path d="M30 44C26 24 40 12 53 14C68 15 73 28 68 46C67 37 64 31 58 29C53 33 42 31 36 33C33 36 31 40 30 44Z" fill="#171119"/>
<path d="M36 33C42 30 54 33 60 28" stroke="#3a2a40" stroke-width="1" fill="none"/>
<path d="M36 57C41 72 59 72 64 57C60 64 40 64 36 57Z" fill="#241719" opacity=".5"/>
<path d="M38.5 44.2Q43.5 41 48.5 44" stroke="#171119" stroke-width="1.9" fill="none" stroke-linecap="round"/>
<path d="M51.5 44Q56.5 41 61.5 44.2" stroke="#171119" stroke-width="1.9" fill="none" stroke-linecap="round"/>
<path d="M39.5 48.4Q43.5 46 47.5 48.4Q43.5 50.6 39.5 48.4Z" fill="#f4eee3"/><path d="M52.5 48.4Q56.5 46 60.5 48.4Q56.5 50.6 52.5 48.4Z" fill="#f4eee3"/>
<circle cx="43.8" cy="48.3" r="1.35" fill="#1a1212"/><circle cx="56.8" cy="48.3" r="1.35" fill="#1a1212"/>
<circle cx="43.3" cy="47.8" r=".45" fill="#19f0ff"/><circle cx="56.3" cy="47.8" r=".45" fill="#19f0ff"/>
<path d="M50 49V57Q48 58.5 51.5 58.7" stroke="#7d4a38" stroke-width="1.1" fill="none" stroke-linecap="round"/>
<path d="M43.5 63.5Q50 66 56.5 62.8" stroke="#5a2f2c" stroke-width="1.5" fill="none" stroke-linecap="round"/>
<path d="M33 45C32 29 40 20 50 20" stroke="#19f0ff" stroke-width="1.3" fill="none" opacity=".9"/>
<path d="M33.2 50C34 61 41 70 50 73" stroke="#19f0ff" stroke-width="1" fill="none" opacity=".55"/>
<path d="M2 120C4 98 20 90 38 85" stroke="#19f0ff" stroke-width="1.2" fill="none" opacity=".75"/>
<g transform="translate(63 95) rotate(-7)"><rect width="16" height="10.5" rx="1.6" fill="#161a28" stroke="#9aa3c4" stroke-width=".7"/><rect x="1.6" y="1.6" width="9.5" height="4.6" rx=".6" fill="#7fe3b0"/><path d="M2.6 3.4h6M2.6 4.8h4" stroke="#0d3a2a" stroke-width=".7"/><circle cx="13.4" cy="3.2" r="1" fill="#ff2bd6"/><rect x="2" y="7.6" width="12" height="1.6" rx=".5" fill="#2e3550"/></g>
<path d="M69 88L71.5 95" stroke="#9aa3c4" stroke-width=".9"/>
</svg>`;
}

/** Claire "Static" Moreau: sleek bob, worn leather jacket, headphones around her neck, hot magenta / amber light. */
function claireSvg(u: string, view = FULL): string {
  return `<svg ${NS} viewBox="${view}" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Portrait of Claire Moreau">
<defs>
<linearGradient id="${u}bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a0c2a"/><stop offset="1" stop-color="#07040c"/></linearGradient>
<radialGradient id="${u}halo" cx=".5" cy=".42" r=".62"><stop offset="0" stop-color="#ff2bd6" stop-opacity=".5"/><stop offset=".6" stop-color="#ff9d00" stop-opacity=".12"/><stop offset="1" stop-color="#ff2bd6" stop-opacity="0"/></radialGradient>
<linearGradient id="${u}skin" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#f1c3a0"/><stop offset=".55" stop-color="#d79f7c"/><stop offset="1" stop-color="#8f5a4c"/></linearGradient>
<linearGradient id="${u}hair" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a1840"/><stop offset=".5" stop-color="#1e0d22"/><stop offset="1" stop-color="#0d0612"/></linearGradient>
<linearGradient id="${u}jacket" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3c3040"/><stop offset=".5" stop-color="#161018"/><stop offset="1" stop-color="#08060b"/></linearGradient>
</defs>
<rect width="100" height="120" fill="url(#${u}bg)"/>
<circle cx="50" cy="50" r="46" fill="url(#${u}halo)"/>
<g stroke="#ff9d00" stroke-opacity=".5" stroke-width="2.4" stroke-linecap="round">${[0, 1, 2, 3, 4, 5, 6].map((i) => `<path d="M${6 + i * 4} ${34 - [3, 8, 5, 12, 7, 10, 4][i]}V34" />`).join('')}</g>
<g stroke="#ff2bd6" stroke-opacity=".5" stroke-width="2.4" stroke-linecap="round">${[0, 1, 2, 3, 4, 5, 6].map((i) => `<path d="M${68 + i * 4} ${30 - [5, 11, 6, 13, 8, 4, 9][i]}V30" />`).join('')}</g>
<g stroke="#ff2bd6" stroke-opacity=".08" stroke-width=".6">${Array.from({ length: 30 }, (_, i) => `<path d="M0 ${i * 4 + 2}H100"/>`).join('')}</g>
<path d="M2 120C4 98 20 90 36 85L64 85C80 90 96 98 98 120Z" fill="url(#${u}jacket)"/>
<path d="M36 85L22 100L30 120L46 104ZM64 85L78 100L70 120L54 104Z" fill="#1d1621" stroke="#ff9d00" stroke-opacity=".6" stroke-width=".7"/>
<path d="M46 104L50 120L54 104L50 92Z" fill="#c9c3d6" opacity=".9"/>
<path d="M42 70V86Q50 95 58 86V70Z" fill="#b9805f"/>
<path d="M30 78C30 96 38 100 50 100C62 100 70 96 70 78" stroke="#202530" stroke-width="3.2" fill="none" stroke-linecap="round"/>
<rect x="24" y="76" width="9" height="13" rx="3" fill="#101320" stroke="#ff2bd6" stroke-width=".9"/><rect x="67" y="76" width="9" height="13" rx="3" fill="#101320" stroke="#ff9d00" stroke-width=".9"/>
<path d="M34 45C33 29 41 21 50 21C60 21 67 29 66 45C65 59 59 70 50 72C41 70 35 59 34 45Z" fill="url(#${u}skin)"/>
<path d="M27 55C24 28 36 12 51 12C66 12 76 26 72 56C71 62 69 66 66 69C67 55 67 44 64 36C58 31 44 30 37 36C33 44 33 56 34 69C30 66 28 61 27 55Z" fill="url(#${u}hair)"/>
<path d="M37 34C44 28 58 28 64 36" stroke="#ff2bd6" stroke-opacity=".7" stroke-width="1.2" fill="none"/>
<path d="M30 40C28 52 29 60 33 67" stroke="#ff9d00" stroke-opacity=".75" stroke-width="1.1" fill="none"/>
<path d="M39 44Q43.8 41.8 48.2 44.4" stroke="#1e0d22" stroke-width="1.5" fill="none" stroke-linecap="round"/>
<path d="M51.8 44.4Q56.2 41.8 61 44" stroke="#1e0d22" stroke-width="1.5" fill="none" stroke-linecap="round"/>
<path d="M39.8 48.4Q43.8 45.8 47.8 48.4Q43.8 50.8 39.8 48.4Z" fill="#fbf4ee"/><path d="M52.2 48.4Q56.2 45.8 60.2 48.4Q56.2 50.8 52.2 48.4Z" fill="#fbf4ee"/>
<circle cx="44" cy="48.3" r="1.4" fill="#2a1410"/><circle cx="56" cy="48.3" r="1.4" fill="#2a1410"/>
<circle cx="43.5" cy="47.8" r=".5" fill="#ff9d00"/><circle cx="55.5" cy="47.8" r=".5" fill="#ff9d00"/>
<path d="M38.8 47.4L37 46.2M61.2 47.4L63 46.2" stroke="#1e0d22" stroke-width=".9" stroke-linecap="round"/>
<path d="M50 49.5V56.5Q48.4 58 51.5 58" stroke="#a96b55" stroke-width="1" fill="none" stroke-linecap="round"/>
<path d="M43.5 62.4Q50 66.2 57.6 61.6" stroke="#8e2548" stroke-width="2.3" fill="none" stroke-linecap="round"/>
<path d="M57.6 61.6L59 60.4" stroke="#8e2548" stroke-width="1.2" stroke-linecap="round"/>
<circle cx="35.2" cy="55.5" r="1.1" fill="#ff9d00"/>
<path d="M34 45C33 29 41 21 50 21" stroke="#ff2bd6" stroke-width="1.2" fill="none" opacity=".75"/>
<path d="M66 45C67 31 60 22 50 21" stroke="#ff9d00" stroke-width="1" fill="none" opacity=".6"/>
<path d="M2 120C4 98 20 90 36 85" stroke="#ff2bd6" stroke-width="1.2" fill="none" opacity=".8"/>
<path d="M98 120C96 98 80 90 64 85" stroke="#ff9d00" stroke-width="1.2" fill="none" opacity=".65"/>
<g transform="translate(66 99) rotate(10)"><rect width="13" height="8.4" rx="1" fill="#e9e1cc" stroke="#6c5a3a" stroke-width=".6"/><rect x="1.4" y="1.2" width="10.2" height="3.8" fill="#2a1a12"/><circle cx="4" cy="3.1" r="1.2" fill="#ff9d00"/><circle cx="9" cy="3.1" r="1.2" fill="#ff9d00"/><path d="M2 6.8h9" stroke="#6c5a3a" stroke-width=".6"/></g>
</svg>`;
}

export const CHARACTERS: Character[] = [
  {
    id: 'marco', card: 'MARCO', name: 'Marco "Dialtone" Reyes', handle: 'DIALTONE', tag: 'MCR', role: 'ISP Night-Shift Tech', age: 27,
    color: '#19f0ff', color2: '#5b8cff',
    intro: 'Off the night shift with a pocket full of quarters and a pager that won\'t quit. Marco plays cool, patient, and surgical—waiting for the exact split-second the grid opens up.',
    bio: 'At 27, Marco works the graveyard shift babysitting server racks for a local dial-up ISP. Every night after clocking out, he stops by The Copper Relay in his beat-up leather jacket, his dad\'s old dog tags swinging at his chest, pager clipped to his belt and a roll of quarters in his pocket. He\'s spent a month studying the angles of NET-LINK.EXE, convinced the table\'s bumper rhythm runs on the exact same cadence as a 56K modem handshake.',
    stats: { precision: 5, nudge: 3, tempo: 4 },
    callouts: { launch: 'DIALTONE CONNECTED · 56K SYNC', combo: 'CLEAN HANDSHAKE!', tilt: 'EASY ON THE RACK, MARCO' },
    art: { svg: marcoSvg, img: './art/marco.webp', face: './art/marco-face.webp', bust: './art/marco-bust.webp' },
  },
  {
    id: 'claire', card: 'CLAIRE', name: 'Claire "Static" Moreau', handle: 'STATIC', tag: 'CSM', role: 'Late-Night Radio Engineer', age: 25,
    color: '#ff2bd6', color2: '#ff9d00',
    intro: 'Fresh off a midnight radio broadcast and never afraid to ride the tilt sensor. Claire plays fast, loud, and fearless—chasing multipliers until the whole back wall is watching.',
    bio: 'At 25, Claire runs the late-night soundboard at a local independent radio station and learned to hold her own at barroom pinball tables long before she was old enough to order a pint. In a worn leather jacket slung off one shoulder, headphones around her neck and cassette tapes still rattling in her bag, she treats the cabinet like a live amp—slapping the flippers hard and nudging the frame right up to the tilt threshold while the regulars gather behind her shoulder to watch.',
    stats: { precision: 3, nudge: 5, tempo: 5 },
    callouts: { launch: 'STATIC ON AIR · CRANK THE AMP', combo: 'MAX SIGNAL OVERDRIVE!', tilt: 'WATCH THE NEEDLE, CLAIRE' },
    art: { svg: claireSvg, img: './art/claire.webp', face: './art/claire-face.webp', bust: './art/claire-bust.webp' },
  },
];

/** Where the game happens, shown in the dossier drawer. */
export const SETTING =
  'THE COPPER RELAY · AUTUMN 1998. A dimly lit neighbourhood dive bar. Past the jukebox, the payphone and the neon beer signs, ' +
  'the pinball machine stands against the back wall. Regulars call "next" by setting a quarter on the corner of the glass.';

export const DEFAULT_CHARACTER = CHARACTERS[0].id;

export function characterById(id: string | null | undefined): Character {
  return CHARACTERS.find((c) => c.id === id) ?? CHARACTERS[0];
}

/** A 3-letter A–Z arcade tag from free text, or the character's default when the text is not a full tag. */
export function cleanTag(raw: string | null | undefined, c: Character): string {
  const t = (raw ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  return t.length === 3 ? t : c.tag;
}

export function profile(c: Character, tag: string): PlayerProfile {
  return { id: c.id, handle: c.handle, tag, color: c.color, callouts: c.callouts };
}
