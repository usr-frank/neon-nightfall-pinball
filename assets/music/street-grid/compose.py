"""Neon Street Grid (Table Loop): the composition script.  It writes song.json beside it: python compose.py

Zone 0 of Neon Nightfall Pinball.  A 32-bar synthwave loop at 128 BPM in A minor, in two layers: `base` (normal play)
and `zoo` (faded in by the game during multiball, DUAL LINK and ROOT ACCESS).  Every note is written here.  Bars and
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
TITLE = 'Neon Street Grid (Table Loop)'
SEED = blocks.seed(TITLE)
BARS_TOTAL = 32
TEMPO = 128

song = Song(TITLE, bars=BARS_TOTAL, tempo=TEMPO, meter=(4, 4), tail_seconds=6, performance={'version': 2}, config=CONFIG)

# ---------------------------------------------------------------- form
SECTIONS = [
    ('grid', 8, 'the street at night: eight-cylinder bass, the turning arpeggio, the headlight hook'),
    ('cruise', 8, 'the same block again, the hook gone quiet: long headlight beams, the arpeggio filter opening'),
    ('alcove', 8, 'a turn into the alcove: half time, a borrowed lift (F G Em Am), the long melody'),
    ('limousine', 8, 'back on the grid: the hook higher at its end, gallop bass, ready to go round again'),
]
START, LEN = {}, {}
_b = 1
for ident, bars, intent in SECTIONS:
    song.section(ident, bars, intent=intent)
    START[ident], LEN[ident] = _b, bars
    _b += bars


def section_of(bar):
    return next(s for s in START if START[s] <= bar < START[s] + LEN[s])


# ---------------------------------------------------------------- harmony, written once
# The soak: E sounds through every chord of the loop (Fmaj7 and G6 keep it), held on top by the pad.
LOOP = [(1, 'Am'), (2, 'Fmaj7'), (3, 'C'), (4, 'G6'), (5, 'Am'), (6, 'Fmaj7'), (7, 'C'), (8, 'G6')]
ALCOVE = [(1, 1, 'F'), (2, 1, 'G'), (3, 1, 'Em7'), (4, 1, 'Am'), (5, 1, 'Dm9'), (6, 1, 'Em7'), (7, 1, 'Fmaj7'),
          (8, 1, 'Gsus4'), (8, 3, 'G')]
for ident in ('grid', 'cruise', 'limousine'):
    for b, sym in LOOP:
        song.harmony(START[ident] + b - 1, 1, sym)
for b, beat, sym in ALCOVE:
    song.harmony(START['alcove'] + b - 1, beat, sym)


def pcs(symbol):
    return harm_mod.parse(symbol)['pcs']


def bass_pc(symbol):
    return harm_mod.parse(symbol)['bass']


SCALE = [9, 11, 0, 2, 4, 5, 7]          # A natural minor


LADDER = [p for p in range(24, 109) if p % 12 in SCALE]   # every A-minor pitch, low to high


def diatonic(p, steps):
    """`p` moved `steps` scale steps within A minor (p must be in the scale)."""
    return LADDER[LADDER.index(p) + steps]


# ---------------------------------------------------------------- parts
def surge(ident, role, preset, **kw):
    return song.part(ident, role, engine='surge', surge={'preset': preset}, **kw)


def kit(ident, style, kit=None, mix=None):
    return song.part(ident, 'drums', engine='drum_synth', drums=True, kit=dict({'style': style}, **(kit or {})), mix=mix)


def duck(depth, release):
    return {'by': 'kick', 'keys': [36], 'depth_db': depth, 'release_ms': release}


# base layer
lead = surge('lead', 'melody', 'luna/leads/melody_saw', keys=(55, 84), mix={
    'level_dbfs': -19, 'highpass': 200, 'lowpass': 12000, 'reverb_db': -15,
    'delay': {'beats': 0.75, 'feedback': 0.3, 'send_db': -17, 'ping_pong': True, 'highpass': 500, 'lowpass': 6500}})
arp = surge('arp', 'texture', 'damon_armani/plucks/brass_pluck_2', keys=(52, 84), mix={
    'level_dbfs': -25, 'highpass': 160, 'reverb_db': -21, 'duck': duck(3, 160),
    'delay': {'beats': 0.75, 'feedback': 0.28, 'send_db': -18, 'ping_pong': True, 'highpass': 500, 'lowpass': 7000}})
pad = surge('pad', 'harmony', 'jacky_ligon/pads/string_machine_9', keys=(52, 79), mix={
    'level_dbfs': -26, 'highpass': 150, 'reverb_db': -17, 'duck': duck(5, 260),
    'surge_fx': [{'type': 'chorus', 'params': {'modulation_rate': 0.4, 'output_mix': 30}}]})
bass = surge('bass', 'bass', 'slowboat/basses/happy_bass_2', keys=(28, 52), mix={
    'level_dbfs': -20, 'highpass': 30, 'reverb_db': None, 'width': 0.2, 'saturate': 0.2, 'duck': duck(4, 150)})
sub = song.part('sub', 'bass', engine='synth', synth={'preset': 'sub_bass'}, keys=(24, 40), mix={
    'level_dbfs': -28, 'highpass': 20, 'lowpass': 150, 'reverb_db': None, 'duck': duck(5, 150)})
kick = kit('kick', '909', {'tune': -1}, {'level_dbfs': -19, 'reverb_db': None, 'saturate': 0.1})
snare = kit('snare', '808', {'tune': -1, 'decay': 1.1, 'gated_ms': 320, 'gated_db': -2}, {
    'level_dbfs': -21, 'highpass': 120, 'lowpass': 12000, 'reverb_db': -19, 'space': 'plate'})
hats = kit('hats', '909', None, {'level_dbfs': -32, 'highpass': 450, 'reverb_db': -26, 'pan': 0.15})
crash = kit('crash', '909', None, {'level_dbfs': -15, 'level_mode': 'peak', 'highpass': 300, 'reverb_db': -20, 'space': 'hall'})

# zoo layer (multiball): every part on the fx bus, which neither compresses nor saturates, so the layers add up
ZOO = {'bus': 'fx'}
zoo_lead = surge('zoo_lead', 'countermelody', 'zoozither/leads/fish', keys=(55, 88), mix=dict(ZOO, **{
    'level_dbfs': -23, 'highpass': 260, 'lowpass': 10000, 'eq': [{'type': 'high_shelf', 'hz': 6000, 'db': -3}],
    'reverb_db': -15, 'space': 'plate', 'pan': 0.18,
    'delay': {'beats': 0.75, 'feedback': 0.3, 'send_db': -16, 'ping_pong': True, 'highpass': 600, 'lowpass': 6000}}))
zoo_stabs = surge('zoo_stabs', 'rhythm', 'rozzer/chords/m25_stab', keys=(55, 79), mix=dict(ZOO, **{
    'level_dbfs': -27, 'highpass': 220, 'reverb_db': -19, 'space': 'room', 'pan': -0.15, 'duck': duck(4, 160)}))
zoo_spark = surge('zoo_spark', 'texture', 'luna/bells/tubular_bellsish_but_zeroish', keys=(64, 96), mix=dict(ZOO, **{
    'level_dbfs': -31, 'highpass': 500, 'reverb_db': -16, 'space': 'hall',
    'move': {'type': 'swing', 'beats': 8, 'width': 0.5}}))
zoo_drums = kit('zoo_drums', '909', {'tune': 0}, dict(ZOO, **{
    'level_dbfs': -29, 'highpass': 300, 'lowpass': 11000, 'reverb_db': -22, 'space': 'room', 'pan': -0.1}))
zoo_toms = kit('zoo_toms', '808', {'decay': 0.8, 'gated_ms': 220, 'gated_db': -6}, dict(ZOO, **{
    'level_dbfs': -22, 'highpass': 60, 'reverb_db': -16, 'space': 'plate'}))


def play(part, notes, first_bar, shift=0, gain=0, phrase=None):
    for b, beat, p, beats, v in notes:
        part.note(first_bar + b - 1, beat, pitch_of(p) + shift, beats, velocity=max(1, min(127, round(v + gain))),
                  **({'phrase': phrase(b)} if phrase else {}))


def phrases(name, size=2):
    return lambda b: f'{name}_{(b - 1) // size + 1}'


# ---------------------------------------------------------------- the headlight hook (A minor)
# A beam swings up from the kerb (A C E), holds, and dips back; the second time it reaches higher (G5 A5).
HOOK_FRONT = [(1, 1.5, 'A4', .5, 86), (1, 2, 'C5', .5, 88), (1, 2.5, 'E5', 1.5, 98), (1, 4, 'D5', .5, 88), (1, 4.5, 'C5', .5, 86),
              (2, 1, 'C5', .5, 90), (2, 1.5, 'A4', 2, 86),
              (3, 1.5, 'G4', .5, 84), (3, 2, 'C5', .5, 88), (3, 2.5, 'E5', 1, 96), (3, 3.5, 'G5', 1.5, 102),
              (4, 1, 'E5', 1, 94), (4, 2, 'D5', .5, 88), (4, 2.5, 'E5', 1.5, 92)]
HOOK_BACK = [(5, 1.5, 'A4', .5, 88), (5, 2, 'C5', .5, 90), (5, 2.5, 'E5', 1.5, 100), (5, 4, 'D5', .5, 90), (5, 4.5, 'C5', .5, 88),
             (6, 1, 'C5', .5, 92), (6, 1.5, 'A4', 2, 88)]
HOOK_END_LOW = [(7, 1.5, 'G4', .5, 86), (7, 2, 'C5', .5, 90), (7, 2.5, 'E5', 1, 98), (7, 3.5, 'G5', .5, 100), (7, 4, 'A5', 1, 106),
                (8, 1, 'G5', 1.5, 100), (8, 2.5, 'E5', .5, 92), (8, 3, 'D5', 1.5, 92)]
HOOK_END_HIGH = [(7, 1.5, 'G4', .5, 88), (7, 2, 'C5', .5, 92), (7, 2.5, 'E5', 1, 100), (7, 3.5, 'G5', .5, 104), (7, 4, 'B5', 1, 112),
                 (8, 1, 'A5', 1, 106), (8, 2, 'G5', .5, 100), (8, 2.5, 'E5', .5, 96), (8, 3, 'D5', 1, 94), (8, 4, 'E5', .75, 92)]
HOOK_1 = HOOK_FRONT + HOOK_BACK + HOOK_END_LOW
HOOK_2 = HOOK_FRONT + HOOK_BACK + HOOK_END_HIGH

# the beams: long notes that arrive late, the hook's shape slowed down (cruise, base layer)
BEAMS = [(1, 3, 'E5', 2, 80), (2, 3, 'C5', 2, 78), (3, 3, 'G5', 2, 84), (4, 3, 'D5', 2, 80),
         (5, 3, 'E5', 2, 82), (6, 3, 'A4', 2, 78), (7, 3, 'C5', 1, 82), (7, 4, 'E5', 1, 86), (8, 1, 'D5', 3, 84)]

# the alcove melody: long and stepwise, the beam turning a corner
ALCOVE_TUNE = [(1, 1, 'A4', 1.5, 84), (1, 2.5, 'C5', .5, 86), (1, 3, 'F5', 2, 94),
               (2, 1, 'E5', 1, 90), (2, 2, 'D5', 1, 88), (2, 3, 'B4', 2, 86),
               (3, 1, 'G4', .5, 82), (3, 1.5, 'B4', .5, 84), (3, 2, 'D5', 1, 90), (3, 3, 'E5', 2, 94),
               (4, 1, 'C5', 2.5, 88),
               (5, 1, 'A4', 1.5, 86), (5, 2.5, 'D5', .5, 88), (5, 3, 'F5', 2, 96),
               (6, 1, 'G5', 1.5, 100), (6, 2.5, 'E5', .5, 92), (6, 3, 'D5', 2, 90),
               (7, 1, 'C5', 1, 90), (7, 2, 'E5', 1, 94), (7, 3, 'A5', 2, 104),
               (8, 1, 'G5', 1.5, 100), (8, 3, 'D5', 1.5, 92)]

play(lead, HOOK_1, START['grid'], phrase=phrases('hook'))
play(lead, BEAMS, START['cruise'], phrase=phrases('beams'))
play(lead, ALCOVE_TUNE, START['alcove'], phrase=phrases('alcove'))
play(lead, HOOK_2, START['limousine'], gain=3, phrase=phrases('limo'))

# zoo lead: the hook a third below (a twin lead) where the base lead has it, the hook itself in the cruise, a third
# above the alcove tune
SOAK = {'Am': [57, 60, 64, 76], 'Fmaj7': [57, 60, 65, 76], 'C': [55, 60, 64, 76], 'G6': [55, 59, 62, 76]}


def twin(notes, first_bar, below=True):
    """The twin voice: for each note the nearest chord tone a third or fourth away (a sixth if none), leaving out any
    tone a semitone from what the pad holds there, so the two leads never rub against the strings."""
    out = []
    for b, beat, p, beats, v in notes:
        p = pitch_of(p)
        bar = first_bar + b - 1
        sym = song.chord_at(bar, beat)
        pad_pcs = {q % 12 for q in SOAK.get(sym, [])}
        ok_pcs = [c for c in pcs(sym) if not any((c - q) % 12 in (1, 11) for q in pad_pcs)]
        for gaps in ((3, 4, 5), (8, 9)):
            cands = [p - g if below else p + g for g in gaps if (p - g if below else p + g) % 12 in ok_pcs]
            if cands:
                out.append((b, beat, cands[0], beats, v))
                break
    return out


play(zoo_lead, twin(HOOK_1, START['grid']), START['grid'], gain=-6, phrase=phrases('zhook'))
play(zoo_lead, HOOK_1, START['cruise'], gain=2, phrase=phrases('zcruise'))
play(zoo_lead, twin(ALCOVE_TUNE, START['alcove'], below=False), START['alcove'], gain=-4, phrase=phrases('zalcove'))
play(zoo_lead, twin(HOOK_2, START['limousine']), START['limousine'], gain=-3, phrase=phrases('zlimo'))

# ---------------------------------------------------------------- pad: the soak
CHANGES = song.changes()
SOAK = {'Am': [57, 60, 64, 76], 'Fmaj7': [57, 60, 65, 76], 'C': [55, 60, 64, 76], 'G6': [55, 59, 62, 76]}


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


ALC = [(i, c) for i, c in enumerate(CHANGES) if section_of(c[0]) == 'alcove']
ALC_V = voice_lead([c[2] if c[2] != 'Dm9' else 'Dm7' for _, c in ALC], voices=4, low=52, high=74,
                   against=[heard(('lead',))[i] for i, _ in ALC])
ALC_VOICE = {i: v for (i, _), v in zip(ALC, ALC_V)}


def pad_voicing(i, sym):
    return ALC_VOICE[i] if i in ALC_VOICE else SOAK[sym]


def tied(part, vel_of, end_beat):
    """Hold each chord; a tone the next chord keeps is not struck again (the soaked E rides across the loop)."""
    live = {}

    def close(p, at):
        s, v = live.pop(p)
        part.note(int(s // 4) + 1, s % 4 + 1, p, at - s, velocity=v)
    for i, (bar, beat, sym, _) in enumerate(CHANGES):
        at = (bar - 1) * 4 + beat - 1
        voicing = pad_voicing(i, sym)
        for p in list(live):
            if p not in voicing or at - live[p][0] >= 16:
                close(p, at)
        for k, p in enumerate(voicing):
            if p not in live:
                live[p] = (at, vel_of(bar) + (4 if k == len(voicing) - 1 else 0))
    for p in list(live):
        close(p, end_beat)


tied(pad, lambda bar: {'grid': 70, 'cruise': 74, 'alcove': 82, 'limousine': 76}[section_of(bar)], BARS_TOTAL * 4)

# ---------------------------------------------------------------- the lathe: a three-note turn against the four beat
def arp_tones(bar, beat):
    s = pcs(song.chord_at(bar, beat))
    tones = [p for p in range(57, 80) if p % 12 in s]
    return tones[:4]


def lathe(bar, base_v, cell=(0, 1, 2), up=(), length=.22):
    for step in range(16):
        beat = 1 + step * .25
        t = arp_tones(bar, beat)
        p = t[cell[step % len(cell)] % len(t)] + (12 if step in up else 0)
        v = base_v + (12 if step % 4 == 0 else 4 if step % 2 == 0 else 0)
        arp.note(bar, beat, p, length, velocity=v)


for i in range(8):
    lathe(START['grid'] + i, 66 + (2 if i % 2 else 0))
for i in range(8):
    lathe(START['cruise'] + i, 70, up=(7, 15) if i % 2 else (), cell=(0, 1, 2))
for i in range(8):   # alcove: eighths, the turn slowed
    bar = START['alcove'] + i
    for k in range(8):
        t = arp_tones(bar, 1 + k * .5)
        arp.note(bar, 1 + k * .5, t[(0, 2, 1, 3)[k % 4] % len(t)], .4, velocity=68 + (8 if k % 4 == 0 else 0))
for i in range(8):
    lathe(START['limousine'] + i, 72, cell=(0, 1, 2, 3), up=(14, 15) if i % 2 else ())

# ---------------------------------------------------------------- bass: eight cylinders
def root(bar, beat):
    pc = bass_pc(song.chord_at(bar, beat))
    return 24 + pc if pc >= 4 else 36 + pc       # E1 (28) .. D#2 (39)


def cylinders(bar, base, octave=(1, 3, 5, 7), last=()):
    for k in range(8):
        beat = 1 + k * .5
        p = root(bar, beat) + (12 if k in octave else 0)
        if k >= 8 - len(last):
            p = pitch_of(last[k - (8 - len(last))])
        bass.note(bar, beat, p, .36, velocity=base + (14 if k in (0, 3, 6) else 0))


for i in range(8):
    cylinders(START['grid'] + i, 78, octave=(), last={7: ['G1', 'B1']}.get(i, ()))
for i in range(8):
    cylinders(START['cruise'] + i, 80, last={3: ['B1'], 7: ['D2', 'E2']}.get(i, ()))
for i in range(8):   # alcove: long roots, a push into each change
    bar = START['alcove'] + i
    r = root(bar, 1)
    bass.note(bar, 1, r, 1.4, velocity=88)
    bass.note(bar, 2.5, r, .4, velocity=74)
    bass.note(bar, 3, r + 12, .4, velocity=80)
    bass.note(bar, 3.5, r, 1.0 if i != 7 else .4, velocity=78)
    if i == 7:
        bass.note(bar, 4, pitch_of('B1'), .4, velocity=80)
        bass.note(bar, 4.5, pitch_of('D2'), .4, velocity=84)


def gallop(bar, base):
    for q in range(4):
        r = root(bar, 1 + q)
        bass.note(bar, 1 + q, r, .34, velocity=base + 12)
        bass.note(bar, 1.5 + q, r, .16, velocity=base - 2)
        bass.note(bar, 1.75 + q, r + 12 if q in (1, 3) else r, .16, velocity=base + (4 if q in (1, 3) else -4))


for i in range(8):
    gallop(START['limousine'] + i, 80)

for bar in range(1, BARS_TOTAL + 1):        # the sub: one long root a bar
    pc = bass_pc(song.chord_at(bar, 1))
    p = 24 + pc if pc >= 4 else 36 + pc
    while p > 35:
        p -= 12
    sub.note(bar, 1, p, 3.9, velocity=92)

# ---------------------------------------------------------------- drums
def hit(part, bar, beats, key, vel, length=.2):
    for b in beats:
        beat, v = b if isinstance(b, tuple) else (b, vel)
        part.note(bar, beat, key, length, velocity=v)


for sec in ('grid', 'cruise', 'limousine'):
    for i in range(8):
        bar, last = START[sec] + i, i == 7
        hit(kick, bar, [(1, 112), (2, 100), (3, 108), (4, 100)] + ([(4.75, 80)] if i % 4 == 3 and not last else []), 36, 108)
        hit(snare, bar, [(2, 104), (4, 106)] + ([(4.5, 82), (4.75, 90)] if last else []), 38, 104)
        if sec == 'limousine':
            hit(hats, bar, [(1 + .25 * k, 78 if k % 4 == 2 else 58) for k in range(16)], 42, 60)
        else:
            hit(hats, bar, [(1 + .5 * k, 78 if k % 2 else 60) for k in range(8)], 42, 60)
for i in range(8):   # alcove: half time, the snare on 3
    bar = START['alcove'] + i
    hit(kick, bar, [(1, 108)] + ([(2.75, 86)] if i % 2 else [(3.5, 84)]), 36, 108)
    hit(snare, bar, [(3, 108)] + ([(4.5, 76), (4.75, 88)] if i == 7 else []), 38, 104)
    hit(hats, bar, [(1.5, 60), (2.5, 66), (3.5, 60), (4.5, 70)], 42, 60)
for bar, v in [(START['grid'], 104), (START['alcove'], 96), (START['limousine'], 110)]:
    crash.note(bar, 1, 49, 2, velocity=v)

# zoo drums: open hats on the off-beats, a clap on the backbeat, a shaker in sixteenths; toms into every eighth bar
for sec in START:
    for i in range(8):
        bar = START[sec] + i
        half = sec == 'alcove'
        hit(zoo_drums, bar, [(1.5 + q, 84) for q in range(4)], 46, 84, length=.3)
        hit(zoo_drums, bar, [3] if half else [2, 4], 39, 96)
        hit(zoo_drums, bar, [(1 + .25 * k, 70 if k % 2 else 50) for k in range(16) if k % 4 != 2], 70, 60, length=.1)
        if i == 7:
            for beat, key, v in [(3, 50, 92), (3.25, 50, 84), (3.5, 48, 96), (3.75, 47, 90), (4, 45, 100), (4.25, 45, 94),
                                 (4.5, 43, 104), (4.75, 41, 100)]:
                zoo_toms.note(bar, beat, key, .24, velocity=v)
        elif i == 3:
            for beat, key, v in [(4.5, 45, 92), (4.75, 43, 96)]:
                zoo_toms.note(bar, beat, key, .24, velocity=v)

# zoo stabs: the chord on every off-beat eighth of the grid; long pushes in the alcove
STAB_V = voice_lead([('Dm7' if s == 'Dm9' else s) for _, _, s, _ in CHANGES], voices=3, low=60, high=76,
                    against=heard(('lead', 'zoo_lead')))
VOICE = {(bar, beat): v for (bar, beat, _, _), v in zip(CHANGES, STAB_V)}


def stab_at(bar, beat):
    return VOICE[max(k for k in VOICE if k <= (bar, beat))]


for sec in START:
    for i in range(8):
        bar = START[sec] + i
        if sec == 'alcove':
            zoo_stabs.chord(bar, 1, stab_at(bar, 1), 1.4, velocity=92)
            zoo_stabs.chord(bar, 2.5, stab_at(bar, 2.5), .45, velocity=84)
            zoo_stabs.chord(bar, 4.5, stab_at(bar + 1 if bar < BARS_TOTAL else bar, 1), .45, velocity=88)
        else:
            for q in range(4):
                if i == 7 and q == 3:
                    continue
                zoo_stabs.chord(bar, 1.5 + q, stab_at(bar, 1.5 + q), .4, velocity=84 + (8 if q == 1 else 0))

# zoo spark: a bell an octave over the lathe, answering on the off-sixteenths: the zoo of signs
for sec in START:
    for i in range(8):
        bar = START[sec] + i
        pattern = '..B..2..B..1..B.' if i % 2 == 0 else '..1..B..2..B..0.'
        for step, c in enumerate(pattern):
            if c == '.':
                continue
            t = arp_tones(bar, 1 + step * .25)
            p = (t[-1] if c == 'B' else t[int(c)]) + 12
            zoo_spark.note(bar, 1 + step * .25, p, .3, velocity=80 if c == 'B' else 70)

# ---------------------------------------------------------------- processes: the headlights sweep
B = {s: (START[s] - 1) * 4 for s in START}
END = BARS_TOTAL * 4
by_id = {t['id']: t for t in song.project['tracks']}
by_id['arp']['mix']['filter_sweep'] = {'type': 'lowpass', 'resonance': 0.3, 'points': [
    [0, 2600], [B['cruise'], 2600], [B['cruise'] + 14, 7000], [B['cruise'] + 16, 3000], [B['cruise'] + 30, 9000],
    [B['alcove'], 2200], [B['limousine'] - 1, 3200], [B['limousine'], 6000], [END - 1, 6000], [END, 2600]]}


def arc(part, levels):
    points, now = [], None
    for sec in START:
        new = levels.get(sec, now if now is not None else 0)
        if now is None:
            points.append([0, new])
        elif new != now:
            points += [[B[sec] - 0.25, now], [B[sec], new]]
        now = new
    points.append([END, now])
    by_id[part]['mix']['automation'] = points


arc('lead', {'grid': 0, 'cruise': -2.5, 'alcove': 0, 'limousine': 0.8})
arc('pad', {'grid': 0, 'cruise': 0, 'alcove': 1.5, 'limousine': 0})
arc('hats', {'grid': 0, 'cruise': 0.5, 'alcove': -1, 'limousine': 0})
by_id['kick']['mix']['automation'] = [[0, 0], [B['alcove'] - .25, 0], [B['alcove'], -1], [B['limousine'] - .25, -1], [B['limousine'], 0], [END, 0]]

song.project['mix'] = {'chain': 'bus', 'rules': 2, 'target_lufs': -14, 'mono_below_hz': 120}
song.project['loop'] = {'start_bar': 0, 'layers': {
    'base': ['lead', 'arp', 'pad', 'bass', 'sub', 'kick', 'snare', 'hats', 'crash'],
    'zoo': ['zoo_lead', 'zoo_stabs', 'zoo_spark', 'zoo_drums', 'zoo_toms']}}

# ---------------------------------------------------------------- style, words, plan
song.project['brief'] = ('Zone 0 table loop for a synthwave pinball game: heard for minutes under constant sound effects, '
                         'a seamless 60 s loop at 128 BPM with a base layer and an intensity layer (zoo) the game fades in '
                         'for multiball, DUAL LINK and ROOT ACCESS. Lead clear but not insistent.')
song.project['style'] = 'electronic/synthwave'
words = json.loads((FOLDER / 'association.json').read_text(encoding='utf-8'))
song.project['association'] = {
    'source': words['source'], 'seed': words['seed'], 'words': words['words'],
    'whole': ('Midnight on the Neon Street Grid. The tar is soaked with rain and every sign is doubled in it. A white limousine '
              'with suede seats cruises the blocks, its eight cylinders firing in a steady row, its headlights swinging up across '
              'the alcoves where the arcade crowd smokes. Every time the beam passes, the street ducks. In a diner window a stew '
              'of celery turns in a pot like work on a lathe, round and round. Then the multiball lights go on and the whole '
              'street becomes a zoo: every sign, every voice, every cylinder at once.'),
    'gives': [
        {'level': 'harmony', 'what': 'the soak: E sounds through every chord of the loop (Am, Fmaj7, C, G6), held on top by the pad, as the rain '
                                     'holds every sign', 'where': 'bars 1-16, 25-32'},
        {'level': 'rhythm', 'what': 'eight cylinders: a bass of steady eighths, accented 3+3+2; the duck: pad, bass and stabs pulled down on '
                                    'every kick', 'where': 'all bars'},
        {'level': 'melody', 'what': 'the headlight: the hook swings up (A C E) and holds, then dips back; in the cruise only its long beams, '
                                    'arriving late', 'where': 'bars 1-16, 25-32'},
        {'level': 'sounds', 'what': 'the lathe: a three-note arpeggio turning against the four beat, its low-pass swept open like a passing beam',
         'where': 'all bars'},
        {'level': 'form', 'what': 'the alcove: a half-time turn into F G Em Am, then back on the grid; the zoo: a second layer of twin lead, '
                                  'off-beat stabs, open hats and bells that only the multiball switches on', 'where': 'bars 17-24; zoo layer'},
    ],
}
BASE = ['kick', 'snare', 'hats', 'bass', 'sub', 'pad', 'arp', 'zoo_lead', 'zoo_stabs', 'zoo_spark', 'zoo_drums', 'zoo_toms']
song.project['plan'] = {
    'identity': 'a headlight hook that swings up through A C E over a loop where E never stops sounding; eight-cylinder bass; '
                'a second layer that turns the street into a zoo when the multiball lights up',
    'high_point': {'section': 'limousine', 'means': 'the hook reaches B5 for the only time, gallop bass, sixteenth hats, the crash'},
    'sections': [
        {'section': 'grid', 'sounds': BASE + ['crash', 'lead'], 'leads': 'lead', 'intensity': 0.65},
        {'section': 'cruise', 'sounds': BASE + ['lead'], 'leads': 'lead', 'intensity': 0.6,
         'differs': 'the hook reduced to its long beams, the arpeggio filter opening'},
        {'section': 'alcove', 'sounds': BASE + ['crash', 'lead'], 'leads': 'lead', 'intensity': 0.5,
         'differs': 'half time, other chords (F G Em Am Dm9 Em7 Fmaj7 G), a long stepwise tune, the arpeggio in eighths'},
        {'section': 'limousine', 'sounds': BASE + ['crash', 'lead'], 'leads': 'lead', 'intensity': 0.8,
         'differs': 'gallop bass, sixteenth hats, the hook reaching higher'},
    ],
}

# ---------------------------------------------------------------- performance
GRID_PARTS = ['kick', 'snare', 'hats', 'crash', 'arp', 'bass', 'sub', 'zoo_drums', 'zoo_toms', 'zoo_spark']
overrides = {p: None for p in GRID_PARTS}
overrides.update({'lead': {'timing_sd': 4}, 'zoo_lead': {'timing_sd': 4}, 'zoo_stabs': {'timing_sd': 2, 'short_sd': 1, 'spread': 3}})
keep = FOLDER / 'song.json'
expression.apply(song.project, overrides, SEED % 100000, drift='time', keep=str(keep) if keep.is_file() else None)

if (FOLDER / 'decisions.md').is_file():
    song.decisions_from('decisions.md')
print(song.save(FOLDER / 'song.json'))
