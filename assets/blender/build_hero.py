"""
Neon Nightfall Pinball: Blender source for the hero part sprites (core tower, memory scoop, turbine, plunger tip).

Run headless from the repo root (Blender 4.2+ / 5.x, Cycles):
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_hero.py

Writes three atlases with the same layout (960 x 640, 24 px per world unit) into public/art/:
    hero-color.webp  RGBA: the parts lit by the cabinet's key light (straight alpha).
    hero-maps.webp   RGB:  R, G = surface normal x / y (frame: x right, y up the table; 0.5 = flat), B = gloss.
                     The renderer (src/render/litParts.ts) lights every part with the table's live lights from this.
    hero-glow.webp   white + alpha: emissive masks (core cracks / breach glow, plunger slot) tinted at runtime.

Cells (px; world span = px / 24), must match HERO_ATLAS in src/render/litParts.ts:
    core damage stages 0..3   336 x 336 at (0, 0), (336, 0), (0, 336), (336, 336)   centred on CORE, unrotated
                                                                                      (the renderers turn it by CORE.angle)
    scoop (lip + bore)        288 x 288 at (672, 0)                                  centred on LOCK
    turbine                   192 x 192 at (672, 288)                                spins inside the bore
    plunger tip               240 x 144 at (672, 480)                                centred on the tip block

Each cell is rendered three times with every material switched by its MODE nodes: beauty, normal, data (gloss, glow).
Units: 1 Blender unit = 1 world unit. Blender +Y = screen up (the game's +y is down). Key light = the game's SHADOW rig.
"""
import math
import os
import random
import shutil

import bpy
import numpy as np

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'art')
TMP = os.path.join(REPO, 'assets', 'blender', '_hero_tmp')
PPU = 24
ATLAS = (672, 960)  # rows, cols
KEY = (-0.5, 0.86)  # light from the screen's top left (Blender XY)

# CORE.hull relative to its centre before its rotation, screen coordinates (src/constants.ts): an elongated hexagon,
# pointed at both ends (nothing rests on top; balls glance off the lower V toward the flippers' inlanes)
HULL = [(0, -6.6), (4.8, -1.8), (4.8, 1), (0, 7), (-4.8, 1), (-4.8, -1.8)]
# crack polylines (screen, relative), same as the drawn ones in PixiPinballRenderer.build
CRACKS = [
    [(-1, -3.4), (-0.2, -2.2), (-1.4, -1), (-0.6, 0.2)],
    [(1.6, -2.6), (0.8, -1.4), (2.2, -0.2), (1.4, 1.4)],
    [(-3.6, -0.8), (-2.4, -0.2), (-3, 1.2), (-1.2, 0.9), (0.6, 1.6), (3.4, -0.6)],
]


def B(p):
    """Screen-relative (x, y down) -> Blender (x, y up)."""
    return (p[0], -p[1])


# ------------------------------------------------------------------ scene

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.samples = 96
    s.cycles.use_denoising = True
    s.render.film_transparent = True
    s.view_settings.view_transform = 'Standard'
    s.render.resolution_percentage = 100
    s.render.image_settings.file_format = 'OPEN_EXR'
    s.render.image_settings.color_depth = '32'
    # a dark cabinet: flat metal faces look straight up at the dark glass and room, so they stay dark and only
    # bevels turned toward the key light catch it (the live lights add the rest at runtime)
    world = bpy.data.worlds.new('Cabinet')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.035, 0.038, 0.05, 1)
    s.world = world
    sun('key', KEY, 50, 3.2)
    sun('fill', (-KEY[0], -KEY[1]), 30, 0.5, (0.75, 0.85, 1.0))
    # a soft cool area light low over the backglass end: a broad sheen on the upward-facing chrome
    a = bpy.data.lights.new('soft', 'AREA')
    a.energy, a.size, a.color = 900, 18, (0.8, 0.88, 1.0)
    o = bpy.data.objects.new('soft', a)
    s.collection.objects.link(o)
    o.location = (0, 30, 16)
    o.rotation_euler = vec_to_euler((0, -30, -16))
    return s


def vec_to_euler(v):
    from mathutils import Vector
    return Vector(v).to_track_quat('-Z', 'Y').to_euler()


def sun(name, frm, elev, strength, color=(1, 1, 1)):
    d = bpy.data.lights.new(name, 'SUN')
    d.energy = strength
    d.color = color
    d.angle = math.radians(6)
    o = bpy.data.objects.new(name, d)
    bpy.context.scene.collection.objects.link(o)
    az, el = math.atan2(frm[1], frm[0]), math.radians(elev)
    o.rotation_euler = vec_to_euler((-math.cos(el) * math.cos(az), -math.cos(el) * math.sin(az), -math.sin(el)))


def camera(span, w, h):
    s = bpy.context.scene
    s.render.resolution_x, s.render.resolution_y = w, h
    cam = s.camera
    if cam is None:
        c = bpy.data.cameras.new('Cam')
        c.type = 'ORTHO'
        cam = bpy.data.objects.new('Cam', c)
        s.collection.objects.link(cam)
        s.camera = cam
    cam.data.ortho_scale = span
    cam.location = (0, 0, 30)


def clear_objects():
    for o in list(bpy.data.objects):
        if o.type not in ('CAMERA', 'LIGHT'):
            bpy.data.objects.remove(o, do_unlink=True)


# ------------------------------------------------------------------ materials with beauty / normal / data modes

MODES = []  # (is_normal Value node, is_data Value node) of every material


def material(name, color, metallic=0.0, rough=0.4, coat=0.0, glow=0.0, emit=None, emit_strength=0.0, coverage=None,
             base_node=None):
    """Principled material wrapped so a render pass can switch it to its normal or (gloss, glow) data."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes['Principled BSDF']
    out = nt.nodes['Material Output']
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Metallic'].default_value = metallic
    p.inputs['Roughness'].default_value = rough
    if 'Coat Weight' in p.inputs:
        p.inputs['Coat Weight'].default_value = coat
    if emit is not None:
        p.inputs['Emission Color'].default_value = (*emit, 1)
        p.inputs['Emission Strength'].default_value = emit_strength
    if base_node is not None:
        base_node(nt, p)
    # normal: world normal * 0.5 + 0.5 as emission
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    vm = nt.nodes.new('ShaderNodeVectorMath')
    vm.operation = 'MULTIPLY_ADD'
    vm.inputs[1].default_value = (0.5, 0.5, 0.5)
    vm.inputs[2].default_value = (0.5, 0.5, 0.5)
    nt.links.new(geo.outputs['Normal'], vm.inputs[0])
    en = nt.nodes.new('ShaderNodeEmission')
    nt.links.new(vm.outputs['Vector'], en.inputs['Color'])
    # data: (gloss, glow, 0); gloss from roughness, a coat makes it glossier
    gloss = max(0.0, min(1.0, (1 - rough) * (0.6 + 0.4 * metallic) + 0.35 * coat))
    ed = nt.nodes.new('ShaderNodeEmission')
    ed.inputs['Color'].default_value = (gloss, glow, 0, 1)
    is_n = nt.nodes.new('ShaderNodeValue')
    is_d = nt.nodes.new('ShaderNodeValue')
    is_n.outputs[0].default_value = 0
    is_d.outputs[0].default_value = 0
    m1 = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(is_n.outputs[0], m1.inputs['Fac'])
    nt.links.new(p.outputs['BSDF'], m1.inputs[1])
    nt.links.new(en.outputs['Emission'], m1.inputs[2])
    m2 = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(is_d.outputs[0], m2.inputs['Fac'])
    nt.links.new(m1.outputs['Shader'], m2.inputs[1])
    nt.links.new(ed.outputs['Emission'], m2.inputs[2])
    final = m2.outputs['Shader']
    if coverage is not None:  # partly transparent decal (scorch): coverage(nt) -> fac socket
        tr = nt.nodes.new('ShaderNodeBsdfTransparent')
        m3 = nt.nodes.new('ShaderNodeMixShader')
        nt.links.new(coverage(nt), m3.inputs['Fac'])
        nt.links.new(tr.outputs['BSDF'], m3.inputs[1])
        nt.links.new(final, m3.inputs[2])
        final = m3.outputs['Shader']
    nt.links.new(final, out.inputs['Surface'])
    MODES.append((is_n, is_d))
    return m


def set_mode(mode):
    for is_n, is_d in MODES:
        is_n.outputs[0].default_value = 1.0 if mode == 'normal' else 0.0
        is_d.outputs[0].default_value = 1.0 if mode == 'data' else 0.0


def scorch_coverage(strength):
    def cov(nt):
        tc = nt.nodes.new('ShaderNodeTexCoord')
        g = nt.nodes.new('ShaderNodeTexGradient')
        g.gradient_type = 'SPHERICAL'
        nt.links.new(tc.outputs['Object'], g.inputs['Vector'])
        n = nt.nodes.new('ShaderNodeTexNoise')
        n.inputs['Scale'].default_value = 3.0
        mul = nt.nodes.new('ShaderNodeMath')
        mul.operation = 'MULTIPLY'
        nt.links.new(g.outputs['Fac'], mul.inputs[0])
        nt.links.new(n.outputs['Fac'], mul.inputs[1])
        k = nt.nodes.new('ShaderNodeMath')
        k.operation = 'MULTIPLY'
        k.use_clamp = True
        k.inputs[1].default_value = strength
        nt.links.new(mul.outputs[0], k.inputs[0])
        return k.outputs[0]
    return cov


def hazard_stripes(nt, p):
    """Yellow / black diagonal hazard print for the roof plate."""
    tc = nt.nodes.new('ShaderNodeTexCoord')
    w = nt.nodes.new('ShaderNodeTexWave')
    w.wave_type = 'BANDS'
    w.bands_direction = 'DIAGONAL'
    w.inputs['Scale'].default_value = 1.6
    w.inputs['Distortion'].default_value = 0.0
    nt.links.new(tc.outputs['Object'], w.inputs['Vector'])
    r = nt.nodes.new('ShaderNodeValToRGB')
    r.color_ramp.interpolation = 'CONSTANT'
    r.color_ramp.elements[0].color = (0.02, 0.02, 0.022, 1)
    r.color_ramp.elements[1].position = 0.5
    r.color_ramp.elements[1].color = (0.85, 0.62, 0.04, 1)
    nt.links.new(w.outputs['Fac'], r.inputs['Fac'])
    nt.links.new(r.outputs['Color'], p.inputs['Base Color'])


MAT = {}


def mats():
    MAT['gun'] = material('Gunmetal', (0.16, 0.18, 0.23), metallic=1.0, rough=0.42)
    MAT['steel'] = material('BrushedSteel', (0.72, 0.75, 0.82), metallic=1.0, rough=0.3)
    MAT['chrome'] = material('Chrome', (0.92, 0.93, 0.97), metallic=1.0, rough=0.12)
    MAT['dark'] = material('Anodised', (0.03, 0.035, 0.045), metallic=0.6, rough=0.35, coat=0.6)
    MAT['bay'] = material('BayDark', (0.015, 0.017, 0.022), rough=0.6)
    MAT['lens'] = material('Lens', (0.02, 0.02, 0.025), rough=0.08, coat=1.0)
    MAT['crack'] = material('CrackGroove', (0.0, 0.0, 0.0), rough=0.9)
    MAT['ember'] = material('CrackEmber', (0.06, 0.01, 0.01), rough=0.7, glow=1.0, emit=(1.0, 0.18, 0.08), emit_strength=0.8)
    MAT['core'] = material('CoreInside', (0.08, 0.02, 0.02), rough=0.6, glow=1.0, emit=(1.0, 0.3, 0.15), emit_strength=0.5)
    MAT['hazard'] = material('Hazard', (0.8, 0.6, 0.05), metallic=0.2, rough=0.38, coat=0.5, base_node=hazard_stripes)
    MAT['rubber'] = material('Rubber', (0.025, 0.025, 0.03), rough=0.65)
    MAT['slot'] = material('Slot', (0.08, 0.06, 0.1), rough=0.4, glow=1.0, emit=(0.8, 0.7, 1.0), emit_strength=0.6)
    MAT['scorch'] = material('Scorch', (0.01, 0.008, 0.006), rough=0.95, coverage=scorch_coverage(2.2))
    MAT['blade'] = material('Blade', (0.6, 0.63, 0.7), metallic=1.0, rough=0.45)
    MAT['bore'] = material('Bore', (0.09, 0.1, 0.13), metallic=0.3, rough=0.55)


# ------------------------------------------------------------------ geometry helpers

def inset(pts, d):
    """Offset a convex polygon inward by d (any winding)."""
    n = len(pts)
    cx, cy = sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n
    lines = []
    for i in range(n):
        (x0, y0), (x1, y1) = pts[i], pts[(i + 1) % n]
        dx, dy = x1 - x0, y1 - y0
        ln = math.hypot(dx, dy)
        nx, ny = -dy / ln, dx / ln
        if (cx - x0) * nx + (cy - y0) * ny < 0:
            nx, ny = -nx, -ny
        lines.append(((x0 + nx * d, y0 + ny * d), (dx, dy)))
    out = []
    for i in range(n):
        (p, r), (q, s) = lines[i - 1], lines[i]
        den = r[0] * s[1] - r[1] * s[0]
        t = ((q[0] - p[0]) * s[1] - (q[1] - p[1]) * s[0]) / den
        out.append((p[0] + t * r[0], p[1] + t * r[1]))
    return out


def poly_curve(name, pts, closed=True, extrude=0.0, bevel=0.0, bevel_res=4, fill=True, z=0.0, mat=None):
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '2D' if fill else '3D'
    if fill:
        cu.fill_mode = 'BOTH'
    cu.extrude = extrude
    cu.bevel_depth = bevel
    cu.bevel_resolution = bevel_res
    sp = cu.splines.new('POLY')
    sp.points.add(len(pts) - 1)
    for pt, (x, y) in zip(sp.points, pts):
        pt.co = (x, y, 0, 1)
    sp.use_cyclic_u = closed
    o = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(o)
    o.location.z = z
    if mat:
        cu.materials.append(mat)
    return o


def box(name, cx, cy, w, h, depth, z, mat, bevel=0.08, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(cx, cy, z))
    o = bpy.context.active_object
    o.name = name
    o.scale = (w, h, depth)
    o.rotation_euler = rot
    bpy.ops.object.transform_apply(scale=True)
    if bevel > 0:
        mod = o.modifiers.new('bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 3
    o.data.materials.append(mat)
    return o


def sphere(x, y, z, r, mat, flat=1.0):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=(x, y, z), segments=24, ring_count=12)
    o = bpy.context.active_object
    o.scale.z = flat
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def torus(x, y, z, major, minor, mat, flat=1.0):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, location=(x, y, z), major_segments=64, minor_segments=16)
    o = bpy.context.active_object
    o.scale.z = flat
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mat)
    return o


def cylinder(x, y, z, r, depth, mat, verts=48):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=depth, location=(x, y, z), vertices=verts)
    o = bpy.context.active_object
    o.data.materials.append(mat)
    return o


def jagged(pts, rng, rough=0.16):
    """Subdivide a crack polyline with small perpendicular kinks."""
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        ln = math.hypot(dx, dy) or 1
        for k in (1, 2):
            t = k / 3
            j = (rng.random() - 0.5) * 2 * rough
            out.append((a[0] + dx * t - dy / ln * j, a[1] + dy * t + dx / ln * j))
        out.append(b)
    return out


def tube(name, pts, r, z, mat, flat=0.35):
    o = poly_curve(name, pts, closed=False, bevel=r, bevel_res=3, fill=False, z=z, mat=mat)
    o.scale.z = flat
    return o


# ------------------------------------------------------------------ parts

TOP = 1.7  # top face of the tower body (extrude 1.4 + bevel 0.3)


def build_core(stage):
    rng = random.Random(7 + stage)
    hull = [B(p) for p in HULL]
    poly_curve('tower', inset(hull, 0.3), extrude=1.4, bevel=0.3, bevel_res=5, mat=MAT['gun'])
    # roof: hazard-printed plate over the pointed top, with rivets; bent up after the second hit
    plate = poly_curve('roof', inset([(0, 6.15), (4.35, 1.85), (-4.35, 1.85)], 0.55), extrude=0.06, bevel=0.1, bevel_res=3,
                       z=TOP + 0.12, mat=MAT['hazard'])
    rivets = [(0, 4.9), (2.6, 2.3), (-2.6, 2.3)]
    if stage >= 2:
        plate.rotation_euler = (math.radians(-7), math.radians(5), math.radians(3))
        plate.location = (0.15, -0.1, TOP + 0.3)
        rivets = rivets[1:]
    for x, y in rivets:
        sphere(x, y, TOP + 0.3 + (0.15 if stage >= 2 else 0), 0.2, MAT['chrome'], 0.6)
    # lower point: three cooling vents
    for k in range(3):
        box('vent', 0, -3.35 - k * 0.55, 3.0 - k * 0.8, 0.16, 0.12, TOP + 0.04, MAT['bay'], bevel=0.04)
    # server bay: recessed dark well, steel frame, four slats
    box('bay', 0, -0.6, 5.6, 3.6, 0.2, TOP, MAT['bay'], bevel=0.05)
    poly_curve('bayframe', [(-2.85, 1.25), (2.85, 1.25), (2.85, -2.45), (-2.85, -2.45)], closed=True, bevel=0.13, fill=False,
               z=TOP + 0.12, mat=MAT['steel'])
    for i in range(4):
        y = 0.75 - 0.85 * i
        blown = stage >= 3 and i in (1, 2)
        if not blown:
            box(f'slat{i}', 0, y, 4.8, 0.5, 0.18, TOP + 0.16, MAT['steel'], bevel=0.06)
        else:  # blown out: twisted stubs at the frame edges
            for sx in (-1, 1):
                box(f'shard{i}{sx}', sx * 2.0, y + rng.uniform(-0.15, 0.15), 0.9 + rng.random() * 0.4, 0.5, 0.14, TOP + 0.4,
                    MAT['steel'], bevel=0.04, rot=(rng.uniform(-0.5, 0.5), sx * rng.uniform(0.3, 0.6), rng.uniform(-0.4, 0.4)))
    if stage >= 3:  # the exposed core glowing through the hole
        box('coreglow', 0, -0.5, 3.4, 1.6, 0.1, TOP + 0.14, MAT['core'], bevel=0.3)
        tube('coregrid', [(-1.5, -0.5), (1.5, -0.5)], 0.08, TOP + 0.22, MAT['bay'])
    # LED sockets left of the bay (the renderers draw the lit LEDs into them)
    for i in range(3):
        x, y = -3.9, 1.2 - 1.1 * i
        torus(x, y, TOP + 0.02, 0.48, 0.12, MAT['chrome'], 0.6)
        cylinder(x, y, TOP - 0.02, 0.4, 0.1, MAT['lens'], 24)
    # bolts
    for x, y in ((3.9, 1.0), (3.9, -1.0), (-1.4, -2.95), (1.4, -2.95)):
        sphere(x, y, TOP + 0.05, 0.24, MAT['chrome'], 0.55)
        tube('slot', [(x - 0.14, y), (x + 0.14, y)], 0.035, TOP + 0.2, MAT['bay'])
    # damage
    for k in range(min(stage, 3)):
        pts = jagged([B(p) for p in CRACKS[k]], rng)
        tube(f'groove{k}', pts, 0.15, TOP + 0.03 + (0.12 if k == 2 else 0), MAT['crack'])
        tube(f'ember{k}', pts, 0.055, TOP + 0.1 + (0.12 if k == 2 else 0), MAT['ember'])
    if stage >= 2:
        for x, y, r in ((1.6, -1.2, 1.7), (-1.1, 0.4, 1.3)) if stage == 2 else ((1.6, -0.2, 2.2), (-1.4, 0.9, 2.0), (1.0, -3.2, 1.5)):
            bpy.ops.mesh.primitive_circle_add(vertices=48, radius=r, fill_type='NGON', location=(x, y, TOP + 0.5))
            d = bpy.context.active_object
            d.data.materials.append(MAT['scorch'])


def build_scoop():
    # chrome lip, flange, bolts; a deep bore whose floor catches the lip's shadow
    torus(0, 0, 0.3, 4.85, 0.42, MAT['chrome'], 0.6)
    ring = poly_curve('flange', [(5.35 * math.cos(a * math.pi / 32), 5.35 * math.sin(a * math.pi / 32)) for a in range(64)],
                      extrude=0.05, bevel=0.08, z=0.0, mat=MAT['gun'])
    hole = ring.data.splines.new('POLY')  # second spline = the hole: the flange is a ring around the bore
    hole.points.add(63)
    for k, pt in enumerate(hole.points):
        pt.co = (4.4 * math.cos(k * math.pi / 32), 4.4 * math.sin(k * math.pi / 32), 0, 1)
    hole.use_cyclic_u = True
    bpy.ops.mesh.primitive_cylinder_add(radius=4.45, depth=3.6, location=(0, 0, -1.55), vertices=64, end_fill_type='NOTHING')
    wall = bpy.context.active_object
    wall.data.materials.append(MAT['bore'])
    bpy.ops.object.shade_smooth()
    floor = cylinder(0, 0, -3.3, 4.45, 0.1, MAT['bore'], 64)
    floor.name = 'floor'
    for k in range(8):  # radial floor ribs
        a = k * math.pi / 4 + 0.2
        box('rib', 2.6 * math.cos(a), 2.6 * math.sin(a), 3.0, 0.22, 0.1, -3.18, MAT['gun'], bevel=0.03, rot=(0, 0, a))
    for k in range(6):
        a = k * math.pi / 3 + math.pi / 6
        cylinder(4.85 * math.cos(a), 4.85 * math.sin(a), 0.5, 0.2, 0.18, MAT['steel'], 6)


def build_turbine():
    for k in range(7):
        pts_l, pts_t = [], []
        for i in range(12):
            r = 1.0 + 2.65 * i / 11
            sweep = 0.55 * (r - 1.0) / 2.65
            w = 0.38 - 0.18 * i / 11
            pts_l.append((r * math.cos(sweep), r * math.sin(sweep)))
            pts_t.append((r * math.cos(sweep - w), r * math.sin(sweep - w)))
        blade = poly_curve(f'blade{k}', pts_l + pts_t[::-1], extrude=0.05, bevel=0.05, bevel_res=2, mat=MAT['blade'])
        blade.rotation_mode = 'XYZ'
        blade.rotation_euler = (math.radians(14), 0, k * 2 * math.pi / 7)
    cylinder(0, 0, 0.15, 1.05, 0.4, MAT['gun'], 32)
    sphere(0, 0, 0.35, 0.8, MAT['chrome'], 0.45)


def build_plunger():
    # anodised tip block (8.8 x 4) with a chrome bevel, a rubber pad where the ball sits and a lit charge slot
    box('block', 0, 0, 8.6, 3.8, 1.4, 0, MAT['dark'], bevel=0.45)
    poly_curve('band', [(-4.25, 1.75), (4.25, 1.75), (4.25, -1.75), (-4.25, -1.75)], closed=True, bevel=0.1, fill=False,
               z=0.55, mat=MAT['steel'])
    bpy.ops.mesh.primitive_cylinder_add(radius=0.32, depth=7.6, location=(0, 1.55, 0.75), vertices=24, rotation=(0, math.pi / 2, 0))
    pad = bpy.context.active_object
    pad.scale.y = 0.8
    pad.data.materials.append(MAT['rubber'])
    bpy.ops.object.shade_smooth()
    box('groove', 0, 1.0 - 0.15, 7.4, 0.7, 0.1, 0.68, MAT['bay'], bevel=0.04)
    box('slot', 0, 1.0 - 0.15, 7.0, 0.36, 0.1, 0.72, MAT['slot'], bevel=0.05)
    for sx in (-1, 1):
        cylinder(sx * 3.4, -0.55, 0.7, 0.32, 0.14, MAT['chrome'], 6)
        tube('screwslot', [(sx * 3.4 - 0.2, -0.55), (sx * 3.4 + 0.2, -0.55)], 0.05, 0.82, MAT['bay'])
    for i in range(5):  # knurled grip lines
        box('knurl', -2.0 + i * 1.0, -0.9, 0.12, 1.1, 0.06, 0.7, MAT['steel'], bevel=0.02)


# ------------------------------------------------------------------ render + pack

def render(path):
    s = bpy.context.scene
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path)
    a = np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)[::-1].copy()
    bpy.data.images.remove(img)
    return a


def render_cell(name, span, w, h):
    camera(span, w, h)
    s = bpy.context.scene
    set_mode('beauty')
    s.cycles.samples, s.cycles.use_denoising = 128, True
    beauty = render(os.path.join(TMP, f'{name}-b.exr'))
    s.cycles.samples, s.cycles.use_denoising = 12, False
    set_mode('normal')
    normal = render(os.path.join(TMP, f'{name}-n.exr'))
    set_mode('data')
    data = render(os.path.join(TMP, f'{name}-d.exr'))
    set_mode('beauty')
    return beauty, normal, data


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def gauss_blur(a, sigma):
    r = max(1, int(sigma * 3))
    k = np.exp(-(np.arange(-r, r + 1) ** 2) / (2 * sigma * sigma)).astype(np.float32)
    k /= k.sum()
    for ax in (0, 1):
        pad = [(0, 0)] * a.ndim
        pad[ax] = (r, r)
        p = np.pad(a, pad)
        a = sum(np.take(p, np.arange(i, i + a.shape[ax]), axis=ax) * k[i] for i in range(2 * r + 1))
    return a


def pack(cell, atlases, x, y):
    beauty, normal, data = cell
    h, w = beauty.shape[:2]
    a = np.clip(beauty[..., 3:4], 0, 1)
    safe = np.maximum(a, 1e-4)
    color = np.zeros((h, w, 4), np.float32)
    color[..., :3] = srgb(beauty[..., :3] / safe)
    color[..., 3:] = a
    na = np.maximum(normal[..., 3:4], 1e-4)
    n = np.clip(normal[..., :3] / na, 0, 1)
    flat = normal[..., 3:4] < 0.02
    maps = np.zeros((h, w, 4), np.float32)
    maps[..., 0] = np.where(flat[..., 0], 0.5, n[..., 0])
    maps[..., 1] = np.where(flat[..., 0], 0.5, n[..., 1])
    maps[..., 2] = np.where(flat[..., 0], 0.0, np.clip(data[..., 0] / np.maximum(data[..., 3], 1e-4), 0, 1))
    maps[..., 3] = 1.0
    g = np.clip(data[..., 1], 0, 1)  # glow mask (premultiplied by coverage)
    v = g + gauss_blur(g, 1.6) * 0.6 + gauss_blur(g, 4.0) * 0.3
    glow = np.ones((h, w, 4), np.float32)
    glow[..., 3] = 1 - np.exp(-v * 1.6)
    for atlas, img in zip(atlases, (color, maps, glow)):
        atlas[y:y + h, x:x + w] = img


def save_webp(rgba, path, alpha=True, quality=90):
    h, w = rgba.shape[:2]
    img = bpy.data.images.new('hero', w, h, alpha=alpha)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(np.clip(rgba[::-1], 0, 1).astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'WEBP'
    img.save(quality=quality)
    bpy.data.images.remove(img)
    print('wrote', path)


def main():
    os.makedirs(TMP, exist_ok=True)
    reset()
    mats()
    rows, cols = ATLAS
    atlases = [np.zeros((rows, cols, 4), np.float32) for _ in range(3)]
    atlases[1][..., 0:2] = 0.5
    atlases[1][..., 3] = 1.0
    atlases[2][..., 0:3] = 1.0
    for stage, (x, y) in enumerate(((0, 0), (336, 0), (0, 336), (336, 336))):
        clear_objects()
        build_core(stage)
        pack(render_cell(f'core{stage}', 14, 336, 336), atlases, x, y)
    clear_objects()
    build_scoop()
    pack(render_cell('scoop', 12, 288, 288), atlases, 672, 0)
    clear_objects()
    build_turbine()
    pack(render_cell('turbine', 8, 192, 192), atlases, 672, 288)
    clear_objects()
    build_plunger()
    pack(render_cell('plunger', 10, 240, 144), atlases, 672, 480)
    save_webp(atlases[0], os.path.join(OUT, 'hero-color.webp'), quality=92)
    save_webp(atlases[1], os.path.join(OUT, 'hero-maps.webp'), alpha=False, quality=95)
    save_webp(atlases[2], os.path.join(OUT, 'hero-glow.webp'), quality=88)
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == '__main__':
    main()
