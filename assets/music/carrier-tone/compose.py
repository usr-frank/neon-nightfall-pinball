"""Carrier Tone (Attract Loop): the composition script.  It writes song.json beside it: python compose.py

The menu / attract theme of Neon Nightfall Pinball: a 24-bar synthwave loop at 92 BPM in D minor, every chord holding the
dial tone's F and A.  Every note is written here.  Bars and beats count from 1; a beat is a quarter note."""
import json
import os
import sys

HERE = {os.path.normcase(os.path.realpath(d)) for d in (os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.realpath(__file__)))}
sys.path[:] = [p for p in sys.path if os.path.normcase(os.path.realpath(p or os.curdir)) not in HERE]
from pathlib import Path  # noqa: E402

SKILL = Path(os.environ.get('MUSIC_SKILL_SCRIPTS') or Path.home() / '.claude/plugins/cache/music-skill/music-skill/0.13.0/skills/music-production/scripts')
sys.path.insert(0, str(SKILL))
CONFIG = os.environ.get('MUSIC_SKILL_CONFIG') or str(Path.home() / '.music-skill/local-config.json')
from musiclib import blocks, expression, harmony as harm_mod  # noqa: E402
from musiclib.builder import Song, pitch_of  # noqa: E402
from musiclib.voicing import voice_lead  # noqa: E402

FOLDER = Path(__file__).resolve().parent
TITLE = 'Carrier Tone (Attract Loop)'
SEED = blocks.seed(TITLE)
BARS_TOTAL = 24
TEMPO = 92

song = Song(TITLE, bars=BARS_TOTAL, tempo=TEMPO, meter=(4, 4), tail_seconds=6, performance={'version': 2}, config=CONFIG)

SECTIONS = [
    ('doorstep', 8, 'the diner doorstep: the dial tone, the jukebox keys, a knee bouncing; the owl heard far off'),
    ('hoot', 8, 'the owl: a falling third (A F) that the tune grows from'),
    ('ramp', 8, 'up the parking ramp: the bass and the tune climb to A5, then come back down to the doorstep'),
]
START, LEN = {}, {}
_b = 1
for ident, bars, intent in SECTIONS:
    song.section(ident, bars, intent=intent)
    START[ident], LEN[ident] = _b, bars
    _b += bars


def section_of(bar):
    return next(s for s in START if START[s] <= bar < START[s] + LEN[s])


# ---------------------------------------------------------------- harmony: every chord keeps F or A (the dial tone)
DOOR = ['Dm9', 'Bbmaj9', 'Fadd9', 'Gm11', 'Dm9', 'Bbmaj7', 'Gm9', 'C13sus4']
RAMP = ['Bbmaj7', 'C13sus4', 'Dm9', 'Fadd9', 'Gm9', 'Fadd9/A', 'Bbmaj7', 'C13sus4']
HARMONY = {'doorstep': DOOR, 'hoot': DOOR, 'ramp': RAMP}
for sec, chords in HARMONY.items():
    for i, sym in enumerate(chords):
        song.harmony(START[sec] + i, 1, sym)


def pcs(symbol):
    return harm_mod.parse(symbol)['pcs']


def bass_pc(symbol):
    return harm_mod.parse(symbol)['bass']


def surge(ident, role, preset, **kw):
    return song.part(ident, role, engine='surge', surge={'preset': preset}, **kw)


def kit(ident, style, kit=None, mix=None):
    return song.part(ident, 'drums', engine='drum_synth', drums=True, kit=dict({'style': style}, **(kit or {})), mix=mix)


def duck(depth, release):
    return {'by': 'kick', 'keys': [36], 'depth_db': depth, 'release_ms': release}


lead = surge('lead', 'melody', 'factory/leads/square', keys=(60, 84), mix={
    'level_dbfs': -20, 'highpass': 220, 'reverb_db': -13, 'space': 'plate',
    'delay': {'beats': 0.75, 'feedback': 0.38, 'send_db': -14, 'ping_pong': True, 'highpass': 500, 'lowpass': 4500}})
keys = surge('keys', 'harmony', 'cybersoda/keys/vintage_ep', keys=(50, 79), mix={
    'level_dbfs': -23, 'highpass': 140, 'reverb_db': -17, 'pan': -0.2,
    'surge_fx': [{'type': 'chorus', 'params': {'modulation_rate': 0.35, 'output_mix': 30}}]})
pad = surge('pad', 'harmony', 'emu/pads/fuzzy_speaks', keys=(45, 79), mix={
    'level_dbfs': -26, 'highpass': 120, 'reverb_db': -15, 'duck': duck(3, 300), 'pan': 0.15})
carrier = song.part('carrier', 'texture', engine='synth', synth={
    'oscillators': [{'wave': 'sine', 'level': 1.0}],
    'amp': {'attack': 1.2, 'decay': 0.2, 'sustain': 1.0, 'release': 2.0}}, keys=(60, 72), mix={
    'level_dbfs': -34, 'highpass': 200, 'lowpass': 2000, 'reverb_db': -20, 'width': 0.0})
bass = surge('bass', 'bass', 'bluelight/basses/bass_7', keys=(28, 58), mix={
    'level_dbfs': -21, 'highpass': 30, 'reverb_db': None, 'width': 0.1, 'saturate': 0.15, 'duck': duck(3, 200)})
kick = kit('kick', '808', {'tune': -2, 'decay': 1.2}, {'level_dbfs': -21, 'reverb_db': None})
snare = kit('snare', '808', {'tune': -2, 'decay': 1.0, 'gated_ms': 380, 'gated_db': -3}, {
    'level_dbfs': -23, 'highpass': 140, 'reverb_db': -16, 'space': 'plate'})
hats = kit('hats', '808', None, {'level_dbfs': -33, 'highpass': 500, 'reverb_db': -24, 'pan': 0.2})
chalk = kit('chalk', '808', {'tune': 4}, {'level_dbfs': -33, 'highpass': 700, 'reverb_db': -16, 'pan': -0.3,
                                          'delay': {'beats': 0.75, 'feedback': 0.3, 'send_db': -14, 'ping_pong': True, 'highpass': 800}})


def play(part, notes, first_bar, shift=0, gain=0, phrase=None):
    for b, beat, p, beats, v in notes:
        part.note(first_bar + b - 1, beat, pitch_of(p) + shift, beats, velocity=max(1, min(127, round(v + gain))),
                  **({'phrase': phrase(b)} if phrase else {}))


def phrases(name, size=2):
    return lambda b: f'{name}_{(b - 1) // size + 1}'


# ---------------------------------------------------------------- the carrier: F4 and A4, the dial tone, never stopping
for bar in range(1, BARS_TOTAL + 1, 4):
    carrier.chord(bar, 1, [65, 69], 15.9, velocity=80)

# ---------------------------------------------------------------- the owl and the tune
FAR_HOOT = [(4, 2, 'A4', 1, 66), (4, 3, 'F4', 1.5, 60), (8, 2, 'A4', 1, 70), (8, 3, 'F4', 1.5, 64)]
HOOT = [(1, 2, 'A4', 1, 82), (1, 3, 'F4', 2, 78),
        (2, 1.5, 'D5', .5, 84), (2, 2, 'C5', .5, 82), (2, 2.5, 'A4', 1.5, 86), (2, 4, 'F4', 1, 78),
        (3, 2, 'A4', 1, 82), (3, 3, 'F4', 1, 78), (3, 4, 'G4', 1, 80),
        (4, 1, 'A4', .5, 84), (4, 1.5, 'Bb4', .5, 86), (4, 2, 'D5', 2, 92), (4, 4, 'C5', 1, 84),
        (5, 2, 'A4', 1, 84), (5, 3, 'F4', 2, 80),
        (6, 1.5, 'F5', .5, 90), (6, 2, 'D5', .5, 88), (6, 2.5, 'D5', 1, 90), (6, 3.5, 'C5', .5, 84), (6, 4, 'A4', 1, 84),
        (7, 1, 'D5', 1.5, 86), (7, 2.5, 'A4', .5, 82), (7, 3, 'G4', 2, 82),
        (8, 1, 'F4', .5, 80), (8, 1.5, 'G4', .5, 82), (8, 2, 'C5', 2.5, 86)]
CLIMB = [(1, 1, 'F4', .5, 84), (1, 1.5, 'A4', .5, 86), (1, 2, 'D5', 2, 92),
         (2, 1, 'C5', 1, 88), (2, 2, 'F5', 2, 96),
         (3, 1, 'D5', 1.5, 92), (3, 2.5, 'C5', .5, 86), (3, 3, 'A4', 2, 88),
         (4, 1, 'G4', .5, 86), (4, 1.5, 'A4', .5, 88), (4, 2, 'C5', 1, 92), (4, 3, 'G5', 2, 100),
         (5, 1, 'F5', 1.5, 98), (5, 2.5, 'G5', .5, 92), (5, 3, 'D5', 2, 90),
         (6, 1, 'C5', 1, 92), (6, 2, 'F5', 1, 98), (6, 3, 'A5', 2, 106),
         (7, 1, 'A5', 1.5, 102), (7, 2.5, 'F5', .5, 94), (7, 3, 'D5', 2, 92),
         (8, 1, 'C5', 1, 86), (8, 2, 'A4', 1, 80), (8, 3, 'F4', 1.5, 74)]
play(lead, FAR_HOOT, START['doorstep'], phrase=lambda b: f'far_{b}')
play(lead, HOOT, START['hoot'], phrase=phrases('hoot'))
play(lead, CLIMB, START['ramp'], phrase=phrases('ramp'))
by_id = {t['id']: t for t in song.project['tracks']}
by_id['lead']['mix']['automation'] = [[0, -5], [START['hoot'] * 4 - 4.25, -5], [START['hoot'] * 4 - 4, 0], [BARS_TOTAL * 4, 0]]

# ---------------------------------------------------------------- pad and keys, voiced round the dial tone and the tune
CHANGES = song.changes()


def heard(parts, least=0.5):
    out = []
    for bar, beat, _, beats in CHANGES:
        a = (bar - 1) * 4 + beat - 1
        found = set()
        for t in song.project['tracks']:
            if t['id'] in parts:
                found |= {n['pitch'] for n in t['notes'] if min(n['on'] + n['duration'], a + beats) - max(n['on'], a) >= least - 1e-6}
        out.append(sorted(found))
    return out


PLAIN = {'Dm9': 'Dm7', 'Gm9': 'Gm7', 'Gm11': 'Gm7', 'Bbmaj9': 'Bbmaj7', 'Fadd9': 'F', 'Fadd9/A': 'F/A', 'C13sus4': 'Csus4'}
PAD_V = voice_lead([PLAIN.get(s, s) for _, _, s, _ in CHANGES], voices=4, low=50, high=74, against=heard(('lead', 'carrier')))
for (bar, beat, _, beats), v in zip(CHANGES, PAD_V):
    pad.chord(bar, beat, v, beats - 0.05, velocity={'doorstep': 70, 'hoot': 74, 'ramp': 80}[section_of(bar)])
KEY_V = voice_lead([PLAIN.get(s, s) for _, _, s, _ in CHANGES], voices=3, low=55, high=72,
                   against=[a + b for a, b in zip(heard(('lead', 'carrier')), PAD_V)])
KNEE = {'doorstep': [(1, 1.4, 78), (2.5, .9, 70), (4, .9, 72)],
        'hoot': [(1, 2.4, 72), (3.5, .9, 66)],
        'ramp': [(1, 1.4, 80), (2.5, .9, 72), (3.5, .9, 72), (4.5, .45, 76)]}
for (bar, beat, _, _), v in zip(CHANGES, KEY_V):
    for at, beats, vel in KNEE[section_of(bar)]:
        keys.chord(bar, at, v, beats, velocity=vel)

# ---------------------------------------------------------------- the bass: patient on the doorstep, climbing the ramp
def root(bar):
    pc = bass_pc(song.chord_at(bar, 1))
    return 36 + pc if pc <= 9 else 24 + pc        # Bb1 .. A2


for bar in range(1, BARS_TOTAL + 1):
    r = root(bar)
    sec = section_of(bar)
    i = bar - START[sec]
    if sec == 'doorstep':
        bass.note(bar, 1, r, 2.4, velocity=86)
        bass.note(bar, 3.5, r, 1.2, velocity=76)
    elif sec == 'hoot':
        for beat, up, v in [(1, 0, 90), (2.5, 0, 74), (3, 12, 80), (4.5, 0, 76)]:
            bass.note(bar, beat, r + up, .9 if beat == 1 else .4, velocity=v)
    else:
        nxt = root(bar + 1) if bar < BARS_TOTAL else root(1) + 12 if root(1) < r else root(1)
        for beat, p, v in [(1, r, 92), (2, r, 78), (2.5, r + 12, 82), (3.5, r, 80)]:
            bass.note(bar, beat, p, .45 if beat != 1 else .9, velocity=v)
        step = 1 if nxt > r else -1
        bass.note(bar, 4.5, nxt - step * (2 if abs(nxt - r) > 2 else 1), .45, velocity=82)

# ---------------------------------------------------------------- drums: half time, the knee in the hats, chalk on the cue
def hit(part, bar, beats, key, vel, length=.2):
    for b in beats:
        beat, v = b if isinstance(b, tuple) else (b, vel)
        part.note(bar, beat, key, length, velocity=v)


for bar in range(1, BARS_TOTAL + 1):
    sec = section_of(bar)
    i = bar - START[sec]
    if sec == 'doorstep':                       # waiting: the kick on the one, the hats only on the off-beats
        hit(kick, bar, [(1, 98)] + ([(3.5, 80)] if i % 2 else []), 36, 100)
        hit(snare, bar, [(3, 88)], 38, 100)
        hit(hats, bar, [(1.5 + k, 64) for k in range(4)], 42, 60)
    else:                                       # the knee bounces: eighth hats, the kick pushes
        hit(kick, bar, [(1, 104), (2.75, 82)] + ([(3.5, 86)] if i % 2 else []), 36, 100)
        hit(snare, bar, [(3, 104)], 38, 100)
        hit(hats, bar, [(1 + .5 * k, 70 if k % 2 else 54) for k in range(8)], 42, 60)
    if sec == 'ramp':
        hit(hats, bar, [(1.75, 46), (3.75, 46)], 42, 46)
    if i % 2 == 1:
        hit(chalk, bar, [(4.75, 74)] + ([(2.25, 62)] if sec != 'doorstep' else []), 37, 70)

# ---------------------------------------------------------------- mix, style, words, plan
song.project['mix'] = {'chain': 'bus', 'rules': 2, 'target_lufs': -14, 'mono_below_hz': 120}
song.project['loop'] = {'start_bar': 0}
song.project['brief'] = ('Menu and attract-mode theme for a synthwave pinball game: moody and inviting, heard while nobody plays; '
                         'a seamless loop of about one minute.')
song.project['style'] = 'electronic/synthwave'
words = json.loads((FOLDER / 'association.json').read_text(encoding='utf-8'))
song.project['association'] = {
    'source': words['source'], 'seed': words['seed'], 'words': words['words'],
    'whole': ('Three in the morning on the doorstep of the all-night diner next to the arcade. A driver drinks from a flask and '
              'waits, one knee bouncing. Through the window the pinball cabinet looms, its attract lights grinning at nobody. The '
              'pay phone by the door hums its dial tone from the socket, F and A, and never stops. An owl hoots from the parking '
              'ramp, the leaves rustle, a mantis walks the window ledge, and somebody inside chalks a cue. Then the owl again, and '
              'the driver climbs the ramp to the car, and comes back down to the doorstep, because the cabinet is still grinning.'),
    'gives': [
        {'level': 'harmony', 'what': 'the dial tone: every chord holds F or A (Dm9, Bbmaj9, Fadd9, Gm11, C13sus4), and a sine pair F4 + A4 hums '
                                     'under the whole loop', 'where': 'all bars'},
        {'level': 'melody', 'what': 'the hoot: a falling third, A to F, heard far off first, then grown into the tune; the ramp climbs '
                                    'to A5 and walks back down to the hoot', 'where': 'bars 4, 8, 9-24'},
        {'level': 'rhythm', 'what': 'the knee: half-time drums at 92 with eighth hats that bounce, the jukebox keys on 1, the and of 2 and 4; '
                                    'chalk: a dry rim click with echoes every other bar', 'where': 'all bars'},
        {'level': 'form', 'what': 'doorstep, hoot, ramp: the loop climbs and comes back to the doorstep it started on', 'where': 'all bars'},
    ],
}
song.project['plan'] = {
    'identity': 'a dial tone (F and A) that every chord keeps; an owl\'s falling third that becomes the tune',
    'high_point': {'section': 'ramp', 'means': 'the tune reaches A5, the bass climbs, the keys push on the off-beats'},
    'sections': [
        {'section': 'doorstep', 'sounds': ['kick', 'snare', 'hats', 'chalk', 'bass', 'pad', 'keys', 'carrier', 'lead'], 'intensity': 0.35},
        {'section': 'hoot', 'leads': 'lead', 'intensity': 0.5, 'differs': 'the owl comes close and the tune grows from it; the bass moves; eighth hats and a pushed kick where the doorstep had off-beats and the one'},
        {'section': 'ramp', 'leads': 'lead', 'harmony': 'same', 'intensity': 0.65, 'register': {'lead': 'higher'},
         'differs': 'other chords (Bbmaj7 C13sus4 Dm9 Fadd9 Gm9), the bass climbing to each, the keys pushing'},
    ],
}


def vibrato(part, least=1.4, delay=0.5, hz=5.2, cents=14):
    step = TEMPO / 60 / hz / 4
    points = [[0, 0]]
    for n in sorted(by_id[part]['notes'], key=lambda n: n['on']):
        if n['duration'] < least:
            continue
        t, k = n['on'] + delay, 0
        points.append([round(t, 3), 0])
        while t + step < n['on'] + n['duration'] - 0.1:
            t, k = t + step, k + 1
            points.append([round(t, 3), round((0, 1, 0, -1)[k % 4] * cents / 100 * min(1, k / 8), 3)])
        points.append([round(n['on'] + n['duration'] - 0.05, 3), 0])
    by_id[part]['performance']['bend'] = points


vibrato('lead')

overrides = {p: None for p in ('kick', 'snare', 'chalk', 'bass', 'carrier')}
overrides.update({'hats': {'timing_sd': 2.0, 'short_sd': 1.0}, 'lead': {'timing_sd': 6}, 'keys': {'timing_sd': 5, 'spread': 6}})
keep = FOLDER / 'song.json'
expression.apply(song.project, overrides, SEED % 100000, drift='time', keep=str(keep) if keep.is_file() else None)

if (FOLDER / 'decisions.md').is_file():
    song.decisions_from('decisions.md')
print(song.save(FOLDER / 'song.json'))
