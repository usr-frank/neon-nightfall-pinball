"""
Neon Nightfall Pinball: Blender source for the chrome ball maps.

Run headless from the repo root (Blender 4.2+ / 5.x, Cycles):
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_ball.py

Writes two equirectangular maps into public/art/ that the ball shader (src/render/ballShader.ts) samples:
    ball-env.webp   512 x 256: the cabinet interior seen from the ball's centre (Cycles panorama). The ball's chrome
                    reflects it, so it never rotates with the ball. HDR headroom: stored as sRGB(linear / ENV_GAIN).
    ball-scuff.webp 256 x 128: wear painted on the ball itself (R smudges, G fine scratches, B a faint polish swirl).
                    It is in the ball's body frame, so it turns as the ball rolls.

Map convention (shared with the shader): frame X = screen right, Y = up the table (toward the backbox), Z = up out
of the playfield (toward the glass). For a unit direction d:
    lon = atan2(d.x, d.y)   (0 = toward the backbox, +pi/2 = right)      u = 0.5 + lon / (2 pi)
    lat = asin(d.z)                                                       v = 0.5 - lat / pi   (v = 0 is the top row)

Units: 1 Blender unit = 1 world unit (the ball's radius is 2.2). The ball sits at table (40, 118); everything is
placed relative to it. Zone 0 colours: cyan rail strip on the right, magenta on the left, backbox above.
"""
import math
import os

import bpy
import numpy as np

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'art')
TMP = os.path.join(REPO, 'assets', 'blender', '_ball_tmp')

BALL_R = 2.2
BALL_AT = (40.0, 118.0)  # table x, y the panorama is shot from
ENV_W, ENV_H = 512, 256
SCUFF_W, SCUFF_H = 256, 128
ENV_GAIN = 2.0  # stored = srgb(linear / ENV_GAIN); the shader multiplies back
SEED = 7


def T(x, y, z=0.0):
    """Table coordinates (x right, y down the screen, z above the playfield) -> frame around the ball centre."""
    return (x - BALL_AT[0], BALL_AT[1] - y, z - BALL_R)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.samples = 256
    s.cycles.use_denoising = True
    s.render.film_transparent = False
    s.view_settings.view_transform = 'Standard'
    s.render.resolution_x, s.render.resolution_y = ENV_W, ENV_H
    s.render.resolution_percentage = 100
    world = bpy.data.worlds.new('Room')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.006, 0.007, 0.012, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0
    s.world = world
    return s


def mat(name, color, rough=0.5, metallic=0.0, emit=None, strength=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metallic
    if emit is not None:
        for key in ('Emission Color', 'Emission'):
            if key in p.inputs:
                p.inputs[key].default_value = (*emit, 1)
                break
        p.inputs['Emission Strength'].default_value = strength
    return m


def glow(name, color, strength, see_through=False, ramp_y=None):
    """Pure emitter (no specular). see_through: emission added over whatever lies behind it (lit glass).
    ramp_y = (s0, s1, power): strength runs from s0 at the object's -Y end (the player) to s1 at its +Y end."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    e = nt.nodes.new('ShaderNodeEmission')
    e.inputs['Color'].default_value = (*color, 1)
    e.inputs['Strength'].default_value = strength
    if ramp_y:
        s0, s1, pw = ramp_y
        tc = nt.nodes.new('ShaderNodeTexCoord')
        sep = nt.nodes.new('ShaderNodeSeparateXYZ')
        powr = nt.nodes.new('ShaderNodeMath'); powr.operation = 'POWER'; powr.inputs[1].default_value = pw
        mr = nt.nodes.new('ShaderNodeMapRange')
        mr.inputs['To Min'].default_value, mr.inputs['To Max'].default_value = s0, s1
        nt.links.new(tc.outputs['Generated'], sep.inputs['Vector'])
        nt.links.new(sep.outputs['Y'], powr.inputs[0])
        nt.links.new(powr.outputs['Value'], mr.inputs['Value'])
        nt.links.new(mr.outputs['Result'], e.inputs['Strength'])
    o = nt.nodes.new('ShaderNodeOutputMaterial')
    if see_through:
        t = nt.nodes.new('ShaderNodeBsdfTransparent')
        add = nt.nodes.new('ShaderNodeAddShader')
        nt.links.new(t.outputs['BSDF'], add.inputs[0])
        nt.links.new(e.outputs['Emission'], add.inputs[1])
        nt.links.new(add.outputs['Shader'], o.inputs['Surface'])
    else:
        nt.links.new(e.outputs['Emission'], o.inputs['Surface'])
    return m


def box(name, lo, hi, material):
    """Axis-aligned box between two frame-space corners."""
    cx, cy, cz = ((lo[i] + hi[i]) / 2 for i in range(3))
    sx, sy, sz = (abs(hi[i] - lo[i]) for i in range(3))
    bpy.ops.mesh.primitive_cube_add(size=1, location=(cx, cy, cz))
    o = bpy.context.active_object
    o.name = name
    o.scale = (sx, sy, sz)
    o.data.materials.append(material)
    return o


def disc(name, at, r, material, z_up=True):
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=r, depth=0.05, location=at)
    o = bpy.context.active_object
    o.name = name
    o.data.materials.append(material)
    return o


def build_cabinet():
    floor = mat('Playfield', (0.03, 0.033, 0.045), rough=0.22, metallic=0.3)
    box('Floor', T(-20, -10, -1), T(110, 175, 0), floor)
    cab = mat('Cabinet', (0.015, 0.015, 0.02), rough=0.6)
    steel = mat('Rail', (0.5, 0.53, 0.6), rough=0.25, metallic=1.0)
    # side cabinet walls up to the glass, steel rails on top of the playfield
    box('WallL', T(-6, -10, 0), T(-1, 175, 12), cab)
    box('WallR', T(91, -10, 0), T(96, 175, 12), cab)
    box('RailL', T(-1, -5, 0), T(0.6, 165, 2.2), steel)
    box('RailR', T(89.4, -5, 0), T(91, 165, 2.2), steel)
    # neon strips set into the rail crowns (zone 0: magenta left, cyan right)
    box('NeonL', T(-0.6, 0, 2.2), T(0.2, 160, 2.6), mat('NeonM', (0, 0, 0), emit=(1.0, 0.17, 0.84), strength=14))
    box('NeonR', T(89.8, 0, 2.2), T(90.6, 160, 2.6), mat('NeonC', (0, 0, 0), emit=(0.1, 0.94, 1.0), strength=14))
    # backbox: a tall lit panel beyond the top arch, with a bright DMD band and a magenta/cyan art glow
    box('Backbox', T(-6, -16, 0), T(96, -12, 70), cab)
    box('BackArt', T(4, -11.9, 20), T(86, -11.8, 62), mat('Art', (0, 0, 0), emit=(0.22, 0.08, 0.5), strength=5))
    box('ArtBandM', T(4, -11.7, 38), T(44, -11.6, 46), mat('ArtM', (0, 0, 0), emit=(1.0, 0.2, 0.8), strength=10))
    box('ArtBandC', T(46, -11.7, 38), T(86, -11.6, 46), mat('ArtC', (0, 0, 0), emit=(0.15, 0.9, 1.0), strength=10))
    box('DMD', T(14, -11.7, 50), T(76, -11.6, 58), mat('DMDm', (0, 0, 0), emit=(1.0, 0.55, 0.15), strength=9))
    # the key light: a softbox up the table to the left, 40 deg above the glass (the game's light rig, SHADOW 0.55, 0.95
    # = light from screen (-0.5, -0.86)); its reflection is the ball's main highlight. The dark room is the world colour.
    el, dist = math.radians(40), 60.0
    kx, ky = -0.5 * dist * math.cos(el), 0.86 * dist * math.cos(el)  # frame offset from the ball
    kz = dist * math.sin(el)
    box('KeySoftbox', (kx - 13, ky - 9, kz), (kx + 13, ky + 9, kz + 0.5), glow('KeyM', (1.0, 0.98, 0.95), 14))
    # the glass over the upper playfield, lit from below by the inserts: a broad, dim softbox. It fills the ball's
    # upper half (the viewer leans toward the drain, so the top of the ball faces up the table)
    box('GlassGlow', T(-4, -8, 30), T(94, 150, 31), glow('GlassM', (0.36, 0.4, 0.55), 1.0, see_through=True, ramp_y=(0.03, 2.2, 1.6)))
    # the player end: dark apron and lockdown bar
    box('Apron', T(-6, 158, 0), T(96, 175, 4), cab)
    box('Lockdown', T(-6, 174, 4), T(96, 178, 8), steel)
    # playfield lights the ball rolls past (live flashes are added by the shader; these are the idle glow)
    for (x, y, c) in ((25, 48, (1.0, 0.17, 0.84)), (55, 48, (0.1, 0.94, 1.0)), (40, 62, (0.9, 0.95, 1.0))):
        disc(f'Bumper{x}{y}', T(x, y, 3.0), 4.2, mat(f'B{x}{y}', (0, 0, 0), emit=c, strength=6))
    for i, x in enumerate((28, 40, 52)):  # the 1-2-3 inserts
        disc(f'Insert{i}', T(x, 108, 0.03), 2.2, mat(f'I{i}', (0, 0, 0), emit=(1.0, 0.9, 0.2), strength=2.5))
    for i in range(5):  # chasing shot arrows down both sides
        disc(f'ArrowL{i}', T(5, 72 + i * 7, 0.03), 1.3, mat(f'AL{i}', (0, 0, 0), emit=(1.0, 0.85, 0.2), strength=2))
        disc(f'ArrowR{i}', T(75, 72 + i * 7, 0.03), 1.3, mat(f'AR{i}', (0, 0, 0), emit=(1.0, 0.85, 0.2), strength=2))
    # slings: magenta-lit plastics either side above the flippers
    box('SlingL', T(8, 118, 0), T(14, 136, 2.5), mat('SL', (0, 0, 0), emit=(1.0, 0.17, 0.84), strength=1.5))
    box('SlingR', T(66, 118, 0), T(72, 136, 2.5), mat('SR', (0, 0, 0), emit=(0.1, 0.94, 1.0), strength=1.5))


def camera():
    c = bpy.data.cameras.new('Pano')
    c.type = 'PANO'
    # Blender 4.x+ keeps the panorama type on the camera data (older builds: c.cycles.panorama_type)
    try:
        c.panorama_type = 'EQUIRECTANGULAR'
    except AttributeError:
        c.cycles.panorama_type = 'EQUIRECTANGULAR'
    o = bpy.data.objects.new('Pano', c)
    bpy.context.collection.objects.link(o)
    o.location = (0, 0, 0)
    o.rotation_euler = (math.pi / 2, 0, 0)  # look along +Y (the backbox) with +Z up
    bpy.context.scene.camera = o
    return o


def render_linear(path):
    s = bpy.context.scene
    s.render.image_settings.file_format = 'OPEN_EXR'
    s.render.image_settings.color_depth = '32'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    a = np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)[::-1]  # top row first
    bpy.data.images.remove(img)
    return a[..., :3]


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def save_webp(rgb, path, quality=90):
    h, w = rgb.shape[:2]
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=True)
    img.colorspace_settings.name = 'Non-Color'  # values are already display-encoded: write them untouched
    rgba = np.concatenate([rgb, np.ones((h, w, 1), np.float32)], axis=2)[::-1]
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'WEBP'
    img.save(quality=quality)
    bpy.data.images.remove(img)


def frame_dirs(w, h):
    u = (np.arange(w) + 0.5) / w
    v = (np.arange(h) + 0.5) / h
    lon = (u - 0.5) * 2 * math.pi
    lat = (0.5 - v) * math.pi
    lon, lat = np.meshgrid(lon, lat)
    return np.stack([np.cos(lat) * np.sin(lon), np.cos(lat) * np.cos(lon), np.sin(lat)], axis=-1)


def check_orientation(env):
    """The panorama must follow the shared convention: +Y (backbox) in the centre, +X (cyan rail) to the right."""
    h, w = env.shape[:2]
    band = env[int(h * 0.47):int(h * 0.53)]
    right = band[:, int(w * 0.70):int(w * 0.80)].mean(axis=(0, 1))
    left = band[:, int(w * 0.20):int(w * 0.30)].mean(axis=(0, 1))
    print('orientation check: right', right, 'left', left)
    if left[1] > left[0] and right[0] > right[1]:  # cyan (more green) ended up on the left: mirror
        print('mirroring the panorama to match the convention')
        return env[:, ::-1]
    return env


def blur(a, passes=1):
    for _ in range(passes):
        a = (np.roll(a, 1, 1) + 2 * a + np.roll(a, -1, 1)) / 4
        a = (np.vstack([a[:1], a[:-1]]) + 2 * a + np.vstack([a[1:], a[-1:]])) / 4
    return a


def scuff_map():
    rng = np.random.default_rng(SEED)
    d = frame_dirs(SCUFF_W, SCUFF_H)
    flat = d.reshape(-1, 3)
    # R: smudges, a few soft fingerprint-like blobs (Gaussian in angle around random centres)
    smudge = np.zeros(len(flat), np.float32)
    for _ in range(9):
        c = rng.normal(size=3); c /= np.linalg.norm(c)
        ang = np.arccos(np.clip(flat @ c, -1, 1))
        size = rng.uniform(0.18, 0.4)
        smudge += rng.uniform(0.35, 0.8) * np.exp(-(ang / size) ** 2) * (0.6 + 0.4 * np.sin(ang * 40 + rng.uniform(0, 6)))
    # G: fine scratches, short great-circle arcs (distance to the arc, soft 1-2 px lines)
    scratch = np.zeros(len(flat), np.float32)
    px = 2 * math.pi / SCUFF_W
    for _ in range(40):
        c = rng.normal(size=3); c /= np.linalg.norm(c)
        t = rng.normal(size=3); t -= c * (t @ c); t /= np.linalg.norm(t)
        n = np.cross(c, t)
        half = rng.uniform(0.15, 0.7)
        off = np.abs(np.arcsin(np.clip(flat @ n, -1, 1)))
        along = np.arctan2(flat @ t, flat @ c)
        inside = np.clip((half - np.abs(along)) / 0.05, 0, 1)
        scratch = np.maximum(scratch, rng.uniform(0.4, 1.0) * inside * np.exp(-(off / (px * 0.9)) ** 2))
    # B: polishing swirl, concentric rings around one pole (catches highlights as it turns)
    swirl = 0.5 + 0.5 * np.sin(np.arccos(np.clip(flat[:, 2], -1, 1)) * 60)
    out = np.stack([np.clip(smudge, 0, 1), scratch, swirl * 0.5], axis=1).reshape(SCUFF_H, SCUFF_W, 3)
    return out


def main():
    os.makedirs(TMP, exist_ok=True)
    reset()
    build_cabinet()
    camera()
    env = render_linear(os.path.join(TMP, 'env.exr'))
    env = check_orientation(env)
    env = blur(env, 1)
    save_webp(srgb(env / ENV_GAIN), os.path.join(OUT, 'ball-env.webp'), quality=90)
    # scuff map is already in display values (a mask), store as-is
    save_webp(scuff_map(), os.path.join(OUT, 'ball-scuff.webp'), quality=92)
    print('peak env', float(env.max()), 'mean', float(env.mean()))
    import shutil
    shutil.rmtree(TMP, ignore_errors=True)


main()
