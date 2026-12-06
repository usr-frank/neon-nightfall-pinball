"""Mainframe Core (Zone Loop): the composition script.  It writes song.json beside it: python compose.py

Zone 1 of Neon Nightfall Pinball: a colder 24-bar loop at 128 BPM in E phrygian.  Every note is written here.  Bars and
beats count from 1; a beat is a quarter note."""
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
TITLE = 'Mainframe Core (Zone Loop)'
SEED = blocks.seed(TITLE)
BARS_TOTAL = 24
TEMPO = 128

song = Song(TITLE, bars=BARS_TOTAL, tempo=TEMPO, meter=(4, 4), tail_seconds=6, performance={'version': 2}, config=CONFIG)

SECTIONS = [
    ('aisle', 8, 'the rack aisle: the hopping bass, the ruler-straight sequence, the flickering pad, E against F'),
    ('gallery', 8, 'the operator gallery: the far lead seen through binoculars, a cold descent A G F E'),
    ('mesa', 8, 'the plateau: the whole machine running, the sequence doubled, back down to F for the loop'),
]
START, LEN = {}, {}
_b = 1
for ident, bars, intent in SECTIONS:
    song.section(ident, bars, intent=intent)
    START[ident], LEN[ident] = _b, bars
    _b += bars


def section_of(bar):
    return next(s for s in START if START[s] <= bar < START[s] + LEN[s])


# ---------------------------------------------------------------- harmony: E phrygian, the glare of F over E
HARMONY = {
    'aisle': ['Em', 'F', 'Em', 'F', 'Em', 'F', 'G', 'F'],
    'gallery': ['Am', 'G', 'F', 'Em', 'Am', 'G', 'Fmaj7', 'Esus4'],
    'mesa': ['C', 'Dm', 'Em', 'Em7', 'C', 'Dm', 'F', 'Fmaj9#11'],
}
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


lead = surge('lead', 'melody', 'zoozither/leads/mute', keys=(57, 84), mix={
    'level_dbfs': -20, 'highpass': 250, 'lowpass': 7500, 'reverb_db': -14, 'pan': -0.1,
    'delay': {'beats': 1.5, 'feedback': 0.45, 'send_db': -12, 'ping_pong': True, 'highpass': 600, 'lowpass': 4000}})
seq = surge('seq', 'texture', 'slowboat/sequences/cars', keys=(52, 84), mix={
    'level_dbfs': -27, 'highpass': 200, 'reverb_db': -24, 'duck': duck(3, 140),
    'delay': {'beats': 0.75, 'feedback': 0.25, 'send_db': -20, 'ping_pong': True, 'highpass': 600, 'lowpass': 5000}})
seq_hi = surge('seq_hi', 'texture', 'slowboat/sequences/cars', keys=(64, 96), mix={
    'level_dbfs': -30, 'highpass': 400, 'lowpass': 9000, 'reverb_db': -20, 'pan': 0.35})
pad = surge('pad', 'harmony', 'bluelight/pads/white_room', keys=(50, 79), mix={
    'level_dbfs': -26, 'highpass': 160, 'lowpass': 6000, 'reverb_db': -18, 'duck': duck(4, 200),
    'gate': {'pattern': 'xx.xx.x.xx.x.xx.', 'step_beats': 0.25, 'depth_db': 18}})
bell = surge('bell', 'accent', 'jacky_ligon/keys/bell_song', keys=(72, 100), mix={
    'level_dbfs': -30, 'highpass': 700, 'reverb_db': -14, 'space': 'hall', 'pan': 0.3})
bass = surge('bass', 'bass', 'giana_brotherz/basses/tech_cabinet', keys=(28, 52), mix={
    'level_dbfs': -19, 'highpass': 30, 'reverb_db': None, 'width': 0.1, 'saturate': 0.25, 'duck': duck(4, 140)})
kick = kit('kick', '909', {'tune': -2, 'decay': 0.9}, {'level_dbfs': -19, 'reverb_db': None, 'saturate': 0.15})
clap = kit('clap', '909', {'tune': 1, 'gated_ms': 180, 'gated_db': -8}, {
    'level_dbfs': -23, 'highpass': 200, 'lowpass': 10000, 'reverb_db': -20, 'space': 'room'})
hats = kit('hats', '909', None, {'level_dbfs': -31, 'highpass': 500, 'reverb_db': -28, 'pan': -0.15})
ticks = kit('ticks', '808', {'tune': 3}, {'level_dbfs': -32, 'highpass': 600, 'reverb_db': -22, 'pan': 0.25,
                                          'delay': {'beats': 0.75, 'feedback': 0.35, 'send_db': -14, 'ping_pong': True, 'highpass': 800}})


def play(part, notes, first_bar, shift=0, gain=0, phrase=None):
    for b, beat, p, beats, v in notes:
        part.note(first_bar + b - 1, beat, pitch_of(p) + shift, beats, velocity=max(1, min(127, round(v + gain))),
                  **({'phrase': phrase(b)} if phrase else {}))


def phrases(name, size=2):
    return lambda b: f'{name}_{(b - 1) // size + 1}'


# ---------------------------------------------------------------- the far lead (binoculars): long notes, echoes behind
GALLERY = [(1, 1, 'E5', 2.5, 84), (1, 3.5, 'C5', .5, 78), (1, 4, 'B4', 1, 80),
           (2, 1, 'D5', 3, 86),
           (3, 1, 'C5', 1.5, 82), (3, 2.5, 'A4', .5, 76), (3, 3, 'F5', 2, 92),
           (4, 1, 'E5', 3, 88),
           (5, 1, 'A5', 2.5, 96), (5, 3.5, 'G5', .5, 86), (5, 4, 'E5', 1, 84),
           (6, 1, 'D5', 2, 86), (6, 3, 'B4', 1, 80),
           (7, 1, 'C5', 1.5, 84), (7, 2.5, 'E5', .5, 86), (7, 3, 'A5', 2, 98),
           (8, 1, 'B4', 3, 84)]
# the mesa: the gaze focuses, a two-note figure (B E) tried three times, the third reaching G
MESA = [(1, 1, 'G4', .5, 84), (1, 1.5, 'C5', .5, 86), (1, 2, 'E5', 2, 94),
        (2, 1, 'F5', 1.5, 96), (2, 2.5, 'E5', .5, 88), (2, 3, 'D5', 2, 90),
        (3, 1, 'B4', .5, 86), (3, 1.5, 'E5', 1, 94), (3, 2.5, 'B4', .5, 86), (3, 3, 'E5', 1, 96),
        (4, 1, 'B4', .5, 88), (4, 1.5, 'E5', .5, 94), (4, 2, 'G5', 2.5, 104),
        (5, 1, 'G4', .5, 86), (5, 1.5, 'C5', .5, 88), (5, 2, 'E5', 2, 96),
        (6, 1, 'A5', 1.5, 104), (6, 2.5, 'F5', .5, 94), (6, 3, 'D5', 2, 92),
        (7, 1, 'C5', 1, 90), (7, 2, 'A4', 1, 86), (7, 3, 'C5', 1.5, 88),
        (8, 1, 'B4', 3, 84)]
play(lead, GALLERY, START['gallery'], phrase=phrases('gallery'))
play(lead, MESA, START['mesa'], phrase=phrases('mesa'))

# ---------------------------------------------------------------- the pad: cold, close, gated like a shutter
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


PAD_V = voice_lead([{'Fmaj7': 'F', 'Fmaj9#11': 'Fmaj7'}.get(s, s) for _, _, s, _ in CHANGES], voices=3, low=52, high=71,
                   against=heard(('lead',)))
for (bar, beat, _, beats), v in zip(CHANGES, PAD_V):
    pad.chord(bar, beat, v, beats - 0.05, velocity={'aisle': 72, 'gallery': 78, 'mesa': 84}[section_of(bar)])

# ---------------------------------------------------------------- the ruler: a sixteenth sequence on the grid
def tones(bar, low=52, n=4):
    s = pcs(song.chord_at(bar, 1))
    return [p for p in range(low, low + 24) if p % 12 in s][:n]


RULER = (0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 2, 3, 1, 3)
for bar in range(1, BARS_TOTAL + 1):
    t = tones(bar, 52)
    sec = section_of(bar)
    for step, k in enumerate(RULER):
        v = 74 + (12 if step % 4 == 0 else 0) + (4 if sec == 'mesa' else 0)
        seq.note(bar, 1 + step * .25, t[k], .2, velocity=v)
for bar in range(START['mesa'], BARS_TOTAL + 1):      # the mesa: the sequence an octave up, answering on the off-sixteenths
    t = tones(bar, 64)
    for step in range(1, 16, 2):
        seq_hi.note(bar, 1 + step * .25, t[(step // 2) % len(t)], .18, velocity=70 + (6 if step % 4 == 3 else 0))

# ---------------------------------------------------------------- the bass: the kangaroo, 3+3+2 hops with octave jumps
HOPS = [(0, 0), (3, 12), (6, 0), (8, 0), (11, 12), (14, 0)]


def root(bar):
    pc = bass_pc(song.chord_at(bar, 1))
    return 24 + pc if pc >= 4 else 36 + pc


for bar in range(1, BARS_TOTAL + 1):
    r = root(bar)
    sec = section_of(bar)
    for step, up in HOPS:
        bass.note(bar, 1 + step * .25, r + up, .22 if up else .3, velocity=92 if step in (0, 8) else 82)
    if sec != 'aisle' and bar % 2 == 0:
        bass.note(bar, 4.75, r + 1 if HARMONY[sec][(bar - START[sec])] in ('Em', 'Em7') else r, .2, velocity=78)

# ---------------------------------------------------------------- the glare: a bell on the first beat, every other bar
for bar in range(1, BARS_TOTAL + 1, 2):
    t = tones(bar, 76, 3)
    bell.note(bar, 1, t[-1], 2, velocity=72 if section_of(bar) == 'aisle' else 66)
for bar in (7, 8):     # the forklift backs up: a beep a beat
    for q in range(4):
        bell.note(bar, 1 + q, pitch_of('B5'), .35, velocity=58 + 2 * q)

# ---------------------------------------------------------------- drums
def hit(part, bar, beats, key, vel, length=.2):
    for b in beats:
        beat, v = b if isinstance(b, tuple) else (b, vel)
        part.note(bar, beat, key, length, velocity=v)


for bar in range(1, BARS_TOTAL + 1):
    sec = section_of(bar)
    i = bar - START[sec]
    hit(kick, bar, [(1, 112), (2, 102), (3, 108), (4, 102)], 36, 108)
    if True:
        hit(clap, bar, [(2, 98), (4, 102)], 39, 100)
    hit(hats, bar, [(1 + .25 * k, 76 if k % 4 == 2 else 52) for k in range(16)] if sec == 'mesa'
        else [(1.5 + q, 72) for q in range(4)], 42, 60)
    if sec == 'mesa':
        hit(hats, bar, [(1.5 + q, 74) for q in range(4)], 46, 74, length=.25)
    hit(ticks, bar, [(1.75, 70), (3.25, 66)] if i % 2 == 0 else [(2.75, 70), (4.25, 66), (4.75, 60)], 37, 70)

# ---------------------------------------------------------------- processes
B = {s: (START[s] - 1) * 4 for s in START}
END = BARS_TOTAL * 4
by_id = {t['id']: t for t in song.project['tracks']}
by_id['seq']['mix']['filter_sweep'] = {'type': 'lowpass', 'resonance': 0.35, 'points': [
    [0, 1400], [B['gallery'] - 1, 3800], [B['gallery'], 1800], [B['mesa'] - 1, 4200], [B['mesa'], 5000], [END - 2, 5000], [END, 1400]]}
by_id['lead']['mix']['automation'] = [[0, 0], [B['mesa'] - .25, 0], [B['mesa'], 0.8], [END, 0.8]]

song.project['mix'] = {'chain': 'bus', 'rules': 2, 'target_lufs': -14, 'mono_below_hz': 120}
song.project['loop'] = {'start_bar': 0}

song.project['brief'] = ('Zone 1 loop for a synthwave pinball game, inside the mainframe behind the warp: colder than the street loop, '
                         'heard under sound effects, 45 s seamless at 128 BPM.')
song.project['style'] = 'electronic/synthwave'
words = json.loads((FOLDER / 'association.json').read_text(encoding='utf-8'))
song.project['association'] = {
    'source': words['source'], 'seed': words['seed'], 'words': words['words'],
    'whole': ('Behind the warp is the mainframe: a hall of racks laid out as straight as a ruler on a blueprint, lit by a hard '
              'glare. Their status lights flicker like shutters. A forklift robot backs down the aisle, beeping, carrying tape '
              'reels; data packets jostle and hop between the racks like kangaroos. From the operator gallery, raised like a mesa '
              'over the floor, someone watches through binoculars, every sound coming back from far away. The air is lukewarm '
              'from the fans; the only green is the parsley-coloured phosphor of the terminals.'),
    'gives': [
        {'level': 'harmony', 'what': 'the glare: E phrygian, F major pressing on E minor every other bar; the loop returns from F to Em',
         'where': 'bars 1-8, 23-24 to 1'},
        {'level': 'rhythm', 'what': 'the kangaroo: the bass hops 3+3+2 with octave jumps; the ruler: a sequence locked to the sixteenth grid, '
                                    'nothing swung, nothing rushed', 'where': 'all bars'},
        {'level': 'melody', 'what': 'the binoculars: a far lead of long notes, its echo a dotted quarter behind and loud; in the mesa it '
                                    'focuses on one two-note figure (B E)', 'where': 'bars 9-24'},
        {'level': 'sounds', 'what': 'the shutters: the pad cut by a flickering gate; lukewarm: pads and lead low-passed, no bright air; '
                                    'the forklift: a bell beeping once a beat', 'where': 'all bars; bars 7-8'},
        {'level': 'form', 'what': 'the mesa: a flat first half, then the plateau where everything runs at once', 'where': 'bars 17-24'},
    ],
}
song.project['plan'] = {
    'identity': 'E phrygian in a cold, gated pad; a bass that hops 3+3+2; a lead heard from far away',
    'high_point': {'section': 'mesa', 'means': 'every part sounds, sixteenth hats, the doubled sequence, the lead focused on G5 and A5'},
    'sections': [
        {'section': 'aisle', 'sounds': ['kick', 'clap', 'hats', 'ticks', 'bass', 'pad', 'seq', 'bell'], 'intensity': 0.45},
        {'section': 'gallery', 'sounds': ['kick', 'clap', 'hats', 'ticks', 'bass', 'pad', 'seq', 'bell', 'lead'], 'leads': 'lead',
         'intensity': 0.55, 'differs': 'the far lead enters; the chords descend A G F E'},
        {'section': 'mesa', 'leads': 'lead', 'intensity': 0.75,
         'differs': 'sixteenth and open hats, the sequence doubled an octave up, a busier lead'},
    ],
}

overrides = {p: None for p in ('kick', 'clap', 'hats', 'ticks', 'bass', 'seq', 'seq_hi', 'bell')}
overrides.update({'lead': {'timing_sd': 3}})
keep = FOLDER / 'song.json'
expression.apply(song.project, overrides, SEED % 100000, drift='time', keep=str(keep) if keep.is_file() else None)

if (FOLDER / 'decisions.md').is_file():
    song.decisions_from('decisions.md')
print(song.save(FOLDER / 'song.json'))
