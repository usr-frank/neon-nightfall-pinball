"""
Neon Nightfall Pinball: Blender source for the animated backglass (the header behind the score window and the DMD).

Run headless from the repo root (Blender 4.2+ / 5.x, Cycles):
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_backglass.py

Writes into public/art/ (two zones stacked: rows 0..287 = zone 0, 288..575 = zone 1; 960 x 288 each = the 90 x 27 header):
    backglass.webp       the scene (RGB).
    backglass-maps.webp  lossless data the runtime shader (src/render/backglass.ts) animates with:
        R  blinkable light: windows, rack LEDs, neon signs, beacons (1 = fully lit in the render)
        G  that light's class + random phase: < 0.9 windows / LEDs (slow random on-off), 0.9..0.97 beacons (blink),
           >= 0.97 pulse (the data core)
        B  0 solid, 0.05..0.65 floor (0.65 = nearest; grid pulses run along it), 1 sky / air (searchlights sweep there)
Zone 0 NEON STREET GRID: a dusk skyline over a wet grid street. Zone 1 MAINFRAME CORE: a server-rack corridor with the
core glowing at its end. Every material switches between its beauty shader and its data emission with a MODE value.
"""
import math
import os
import random
import shutil

import bpy
import numpy as np

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'art')
TMP = os.path.join(REPO, 'assets', 'blender', '_backglass_tmp')
W, H = 960, 288
DATA = []  # is_data Value nodes of every material + the world


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.render.resolution_x, s.render.resolution_y = W, H
    s.render.resolution_percentage = 100
    s.view_settings.view_transform = 'Standard'
    s.render.image_settings.file_format = 'OPEN_EXR'
    s.render.image_settings.color_depth = '32'
    DATA.clear()
    return s


def value(nt, v):
    n = nt.nodes.new('ShaderNodeValue')
    n.outputs[0].default_value = v
    return n.outputs[0]


def math_node(nt, op, a, b=None, clamp=False):
    n = nt.nodes.new('ShaderNodeMath')
    n.operation = op
    n.use_clamp = clamp
    for i, x in enumerate((a, b)):
        if x is None:
            continue
        if isinstance(x, (int, float)):
            n.inputs[i].default_value = x
        else:
            nt.links.new(x, n.inputs[i])
    return n.outputs[0]


def combine(nt, r, g, b):
    n = nt.nodes.new('ShaderNodeCombineXYZ')
    for i, x in enumerate((r, g, b)):
        if isinstance(x, (int, float)):
            n.inputs[i].default_value = x
        else:
            nt.links.new(x, n.inputs[i])
    return n.outputs[0]


def depth_code(nt, far):
    """Floor data B: 0.05 (far) .. 0.65 (near) from the camera distance."""
    cam = nt.nodes.new('ShaderNodeCameraData')
    k = math_node(nt, 'DIVIDE', cam.outputs['View Distance'], far)
    k = math_node(nt, 'SUBTRACT', 1.0, k, clamp=True)
    return math_node(nt, 'ADD', math_node(nt, 'MULTIPLY', k, 0.6), 0.05)


def mode_material(name, beauty, data):
    """beauty(nt) -> shader socket, data(nt) -> colour/vector socket (emitted as-is in the data pass)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = beauty(nt)
    e = nt.nodes.new('ShaderNodeEmission')
    nt.links.new(data(nt), e.inputs['Color'])
    mix = nt.nodes.new('ShaderNodeMixShader')
    is_d = nt.nodes.new('ShaderNodeValue')
    is_d.outputs[0].default_value = 0
    nt.links.new(is_d.outputs[0], mix.inputs['Fac'])
    nt.links.new(b, mix.inputs[1])
    nt.links.new(e.outputs['Emission'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])
    DATA.append(is_d)
    return m


def principled(nt, color, rough=0.5, metallic=0.0, emit=None, emit_strength=0.0):
    p = nt.nodes.new('ShaderNodeBsdfPrincipled')
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metallic
    if emit is not None:
        if isinstance(emit, tuple):
            p.inputs['Emission Color'].default_value = (*emit, 1)
        else:
            nt.links.new(emit, p.inputs['Emission Color'])
        p.inputs['Emission Strength'].default_value = emit_strength
    return p


def set_data(on):
    for n in DATA:
        n.outputs[0].default_value = 1.0 if on else 0.0


def cells(nt, hscale, vscale, fx, fz, seed_socket=None):
    """Window / LED grid on vertical faces: (mask of the lit cells, per-cell random 0..1, second random)."""
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['Position'], sep.inputs[0])
    h = math_node(nt, 'ADD', sep.outputs['X'], sep.outputs['Y'])
    u = math_node(nt, 'DIVIDE', h, hscale)
    v = math_node(nt, 'DIVIDE', sep.outputs['Z'], vscale)
    cu, cv = math_node(nt, 'FLOOR', u), math_node(nt, 'FLOOR', v)
    fu, fv = math_node(nt, 'FRACT', u), math_node(nt, 'FRACT', v)
    inside = math_node(nt, 'MULTIPLY',
                       math_node(nt, 'MULTIPLY', math_node(nt, 'GREATER_THAN', fu, fx[0]), math_node(nt, 'LESS_THAN', fu, fx[1])),
                       math_node(nt, 'MULTIPLY', math_node(nt, 'GREATER_THAN', fv, fz[0]), math_node(nt, 'LESS_THAN', fv, fz[1])))
    oi = nt.nodes.new('ShaderNodeObjectInfo')
    seed = math_node(nt, 'MULTIPLY', oi.outputs['Random'], 97.0)
    wn = nt.nodes.new('ShaderNodeTexWhiteNoise')
    wn.noise_dimensions = '3D'
    nt.links.new(combine(nt, cu, cv, seed), wn.inputs['Vector'])
    wn2 = nt.nodes.new('ShaderNodeTexWhiteNoise')
    wn2.noise_dimensions = '3D'
    nt.links.new(combine(nt, cv, seed, cu), wn2.inputs['Vector'])
    return inside, wn.outputs['Value'], wn2.outputs['Value']


def box(name, x, y, z0, w, d, h, mat):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, z0 + h / 2))
    o = bpy.context.active_object
    o.name = name
    o.scale = (w, d, h)
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(mat)
    return o


def emitter(name, color, strength, data_rgb):
    def beauty(nt):
        e = nt.nodes.new('ShaderNodeEmission')
        e.inputs['Color'].default_value = (*color, 1)
        e.inputs['Strength'].default_value = strength
        return e.outputs['Emission']

    def data(nt):
        if callable(data_rgb):
            return data_rgb(nt)
        return combine(nt, *data_rgb)
    return mode_material(name, beauty, data)


def world(beauty_world, data_b=1.0):
    wd = bpy.data.worlds.new('World')
    wd.use_nodes = True
    nt = wd.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = beauty_world(nt)
    bd = nt.nodes.new('ShaderNodeBackground')
    bd.inputs['Color'].default_value = (0, 0, data_b, 1)
    mix = nt.nodes.new('ShaderNodeMixShader')
    is_d = nt.nodes.new('ShaderNodeValue')
    is_d.outputs[0].default_value = 0
    nt.links.new(is_d.outputs[0], mix.inputs['Fac'])
    nt.links.new(bg, mix.inputs[1])
    nt.links.new(bd.outputs['Background'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])
    DATA.append(is_d)
    bpy.context.scene.world = wd


def camera(loc, rot_deg, lens):
    c = bpy.data.cameras.new('Cam')
    c.lens = lens
    c.sensor_fit = 'HORIZONTAL'
    c.sensor_width = 36
    o = bpy.data.objects.new('Cam', c)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = tuple(math.radians(a) for a in rot_deg)
    bpy.context.scene.camera = o


# ------------------------------------------------------------------ zone 0: neon street grid

def zone0():
    rng = random.Random(56)

    def sky(nt):
        tc = nt.nodes.new('ShaderNodeTexCoord')
        sep = nt.nodes.new('ShaderNodeSeparateXYZ')
        nt.links.new(tc.outputs['Generated'], sep.inputs[0])
        ramp = nt.nodes.new('ShaderNodeValToRGB')
        e = ramp.color_ramp.elements
        e[0].position, e[0].color = 0.0, (0.55, 0.07, 0.32, 1)   # the afterglow on the horizon
        e[1].position, e[1].color = 0.22, (0.03, 0.02, 0.09, 1)
        el = e.new(0.08)
        el.color = (0.2, 0.04, 0.2, 1)
        nt.links.new(sep.outputs['Z'], ramp.inputs['Fac'])
        bg = nt.nodes.new('ShaderNodeBackground')
        nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
        bg.inputs['Strength'].default_value = 1.0
        return bg.outputs['Background']
    world(sky)

    # wet street with a neon grid
    def floor_beauty(nt):
        tc = nt.nodes.new('ShaderNodeTexCoord')
        sep = nt.nodes.new('ShaderNodeSeparateXYZ')
        nt.links.new(tc.outputs['Object'], sep.inputs[0])
        lx = math_node(nt, 'LESS_THAN', math_node(nt, 'PINGPONG', math_node(nt, 'DIVIDE', sep.outputs['X'], 6.0), 0.5), 0.035)
        ly = math_node(nt, 'LESS_THAN', math_node(nt, 'PINGPONG', math_node(nt, 'DIVIDE', sep.outputs['Y'], 6.0), 0.5), 0.035)
        line = math_node(nt, 'MAXIMUM', lx, ly)
        mixc = nt.nodes.new('ShaderNodeMix')
        mixc.data_type = 'RGBA'
        mixc.inputs['A'].default_value = (0.0, 0.85, 1.0, 1)
        mixc.inputs['B'].default_value = (1.0, 0.1, 0.8, 1)
        nt.links.new(lx, mixc.inputs['Factor'])
        p = principled(nt, (0.015, 0.016, 0.025), rough=0.12, metallic=0.2, emit=mixc.outputs['Result'], emit_strength=0)
        nt.links.new(math_node(nt, 'MULTIPLY', line, 2.2), p.inputs['Emission Strength'])
        return p.outputs['BSDF']
    floor_m = mode_material('Street', floor_beauty, lambda nt: combine(nt, 0, 0, depth_code(nt, 120.0)))
    bpy.ops.mesh.primitive_plane_add(size=600, location=(0, 200, 0))
    bpy.context.active_object.data.materials.append(floor_m)

    def facade(warm):
        def beauty(nt):
            inside, r1, r2 = cells(nt, 1.0, 1.35, (0.18, 0.82), (0.25, 0.72))
            lit = math_node(nt, 'MULTIPLY', inside, math_node(nt, 'GREATER_THAN', r1, 0.5))
            col = nt.nodes.new('ShaderNodeMix')
            col.data_type = 'RGBA'
            col.inputs['A'].default_value = (1.0, 0.72, 0.4, 1) if warm else (0.45, 0.85, 1.0, 1)
            col.inputs['B'].default_value = (1.0, 0.35, 0.85, 1)
            nt.links.new(math_node(nt, 'GREATER_THAN', r2, 0.82), col.inputs['Factor'])
            p = principled(nt, (0.012, 0.013, 0.028), rough=0.55, emit=col.outputs['Result'], emit_strength=0)
            nt.links.new(math_node(nt, 'MULTIPLY', lit, 1.6), p.inputs['Emission Strength'])
            return p.outputs['BSDF']

        def data(nt):
            inside, r1, _ = cells(nt, 1.0, 1.35, (0.18, 0.82), (0.25, 0.72))
            lit = math_node(nt, 'MULTIPLY', inside, math_node(nt, 'GREATER_THAN', r1, 0.5))
            return combine(nt, lit, math_node(nt, 'MULTIPLY', r1, 0.88), 0.0)
        return mode_material('Facade' + ('W' if warm else 'C'), beauty, data)
    facades = [facade(True), facade(False)]
    roof = mode_material('Roof', lambda nt: principled(nt, (0.01, 0.01, 0.02), rough=0.7).outputs['BSDF'], lambda nt: combine(nt, 0, 0, 0))
    tallest = []
    for row, (y, hmin, hmax) in enumerate(((34, 3, 9), (52, 6, 16), (78, 10, 28))):
        x = -90.0
        while x < 90:
            w = rng.uniform(4, 10)
            h = rng.uniform(hmin, hmax) * (1.25 if abs(x) < 25 and row == 2 else 1.0)
            b = box(f'b{row}', x + w / 2, y + rng.uniform(-3, 3), 0, w, rng.uniform(5, 9), h, facades[rng.random() < 0.6])
            b.data.materials.append(roof)
            for poly in b.data.polygons:  # roofs: no windows
                if poly.normal.z > 0.5:
                    poly.material_index = 1
            tallest.append((h, x + w / 2, b.location.y - 0, w))
            x += w + rng.uniform(0.6, 2.5)
    # neon signs on the front row, rooftop beacons on the tallest towers
    for k in range(7):
        h, x, y, w = tallest[rng.randrange(0, len(tallest) // 3)]
        col = [(0.0, 0.9, 1.0), (1.0, 0.1, 0.8), (0.7, 1.0, 0.1)][k % 3]
        m = emitter(f'sign{k}', col, 6.0, (1.0, rng.uniform(0, 0.88), 0.0))
        box(f'sign{k}', x + rng.uniform(-w / 3, w / 3), y - 4.8, rng.uniform(1.5, max(2.0, h - 4)), 0.7, 0.2, rng.uniform(2.5, 4.5), m)
    beacon = emitter('beacon', (1.0, 0.08, 0.05), 12.0, (1.0, 0.94, 0.0))
    for h, x, y, w in sorted(tallest, reverse=True)[:6]:
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.35, location=(x, y, h + 0.4))
        bpy.context.active_object.data.materials.append(beacon)
    camera((0, -22, 3.2), (94.5, 0, 0), 22)


# ------------------------------------------------------------------ zone 1: mainframe core

def zone1():
    def air(nt):
        bg = nt.nodes.new('ShaderNodeBackground')
        bg.inputs['Color'].default_value = (0.01, 0.03, 0.015, 1)
        return bg.outputs['Background']
    world(air)

    def tiles_beauty(nt):
        tc = nt.nodes.new('ShaderNodeTexCoord')
        sep = nt.nodes.new('ShaderNodeSeparateXYZ')
        nt.links.new(tc.outputs['Object'], sep.inputs[0])
        lx = math_node(nt, 'LESS_THAN', math_node(nt, 'PINGPONG', math_node(nt, 'DIVIDE', sep.outputs['X'], 1.2), 0.5), 0.03)
        ly = math_node(nt, 'LESS_THAN', math_node(nt, 'PINGPONG', math_node(nt, 'DIVIDE', sep.outputs['Y'], 1.2), 0.5), 0.03)
        p = principled(nt, (0.02, 0.03, 0.025), rough=0.2, metallic=0.4, emit=(0.4, 1.0, 0.2), emit_strength=0)
        nt.links.new(math_node(nt, 'MULTIPLY', math_node(nt, 'MAXIMUM', lx, ly), 0.9), p.inputs['Emission Strength'])
        return p.outputs['BSDF']
    floor_m = mode_material('RaisedFloor', tiles_beauty, lambda nt: combine(nt, 0, 0, depth_code(nt, 70.0)))
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 60, 0))
    bpy.context.active_object.data.materials.append(floor_m)
    ceil_m = mode_material('Ceiling', lambda nt: principled(nt, (0.01, 0.012, 0.012), rough=0.6).outputs['BSDF'], lambda nt: combine(nt, 0, 0, 1.0))
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 60, 5.2))
    bpy.context.active_object.data.materials.append(ceil_m)

    def rack_beauty(nt):
        inside, r1, r2 = cells(nt, 0.16, 0.11, (0.3, 0.7), (0.3, 0.7))
        lit = math_node(nt, 'MULTIPLY', inside, math_node(nt, 'GREATER_THAN', r1, 0.35))
        col = nt.nodes.new('ShaderNodeMix')
        col.data_type = 'RGBA'
        col.inputs['A'].default_value = (0.45, 1.0, 0.15, 1)
        col.inputs['B'].default_value = (1.0, 0.62, 0.08, 1)
        nt.links.new(math_node(nt, 'GREATER_THAN', r2, 0.7), col.inputs['Factor'])
        p = principled(nt, (0.03, 0.035, 0.04), rough=0.35, metallic=0.7, emit=col.outputs['Result'], emit_strength=0)
        nt.links.new(math_node(nt, 'MULTIPLY', lit, 3.0), p.inputs['Emission Strength'])
        return p.outputs['BSDF']

    def rack_data(nt):
        inside, r1, _ = cells(nt, 0.16, 0.11, (0.3, 0.7), (0.3, 0.7))
        lit = math_node(nt, 'MULTIPLY', inside, math_node(nt, 'GREATER_THAN', r1, 0.35))
        return combine(nt, lit, math_node(nt, 'MULTIPLY', r1, 0.88), 0.0)
    rack = mode_material('Rack', rack_beauty, rack_data)
    frame = mode_material('RackFrame', lambda nt: principled(nt, (0.12, 0.13, 0.14), rough=0.3, metallic=1.0).outputs['BSDF'],
                          lambda nt: combine(nt, 0, 0, 0))
    for side in (-1, 1):
        y = 1.0
        while y < 58:
            box('rack', side * 3.2, y + 0.6, 0.1, 1.0, 1.15, 4.2, rack)
            box('post', side * 2.68, y, 0.0, 0.08, 0.08, 4.4, frame)
            y += 1.25
        box('tray', side * 2.4, 30, 4.7, 0.6, 60, 0.15, frame)
    strip = emitter('strip', (0.7, 1.0, 0.75), 3.0, (0, 0, 1.0))
    for x in (-1.2, 1.2):
        box('strip', x, 30, 5.15, 0.12, 60, 0.04, strip)
    core = emitter('core', (0.55, 1.0, 0.25), 7.0, (1.0, 0.99, 0.0))
    bpy.ops.mesh.primitive_cylinder_add(radius=1.4, depth=5.2, location=(0, 62, 2.6), vertices=48)
    bpy.context.active_object.data.materials.append(core)
    ring = emitter('ring', (1.0, 0.75, 0.15), 5.0, (1.0, 0.95, 0.0))
    for z in (1.0, 2.6, 4.2):
        bpy.ops.mesh.primitive_torus_add(major_radius=2.0, minor_radius=0.08, location=(0, 62, z))
        bpy.context.active_object.data.materials.append(ring)
    camera((0, -1.5, 2.2), (91, 0, 0), 16)


# ------------------------------------------------------------------ render + pack

def render(path):
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    a = np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)[::-1].copy()
    bpy.data.images.remove(img)
    return a


def render_zone(build, tag):
    s = reset()
    build()
    s.render.film_transparent = False
    set_data(False)
    s.cycles.samples, s.cycles.use_denoising = 256, True
    s.render.filter_size = 1.5
    beauty = render(os.path.join(TMP, f'{tag}-b.exr'))
    set_data(True)
    s.cycles.samples, s.cycles.use_denoising = 1, False
    s.render.filter_size = 0.01  # crisp data: no blended classes along edges
    data = render(os.path.join(TMP, f'{tag}-d.exr'))
    return beauty[..., :3], data[..., :3]


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def save_webp(rgb, path, quality):
    h, w = rgb.shape[:2]
    img = bpy.data.images.new('bg', w, h, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    out = np.ones((h, w, 4), np.float32)
    out[..., :3] = np.clip(rgb, 0, 1)
    img.pixels.foreach_set(out[::-1].ravel())
    img.filepath_raw = path
    img.file_format = 'WEBP'
    img.save(quality=quality)
    bpy.data.images.remove(img)
    print('wrote', path)


def main():
    os.makedirs(TMP, exist_ok=True)
    zones = [render_zone(zone0, 'z0'), render_zone(zone1, 'z1')]
    base = np.concatenate([srgb(b) for b, _ in zones], axis=0)
    maps = np.concatenate([d for _, d in zones], axis=0)
    save_webp(base, os.path.join(OUT, 'backglass.webp'), 90)
    save_webp(maps, os.path.join(OUT, 'backglass-maps.webp'), 100)  # 100 = lossless
    shutil.rmtree(TMP, ignore_errors=True)


main()
