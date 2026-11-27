import html
import math
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DIAGRAMS_DIR = ROOT / 'docs' / 'multisite-redesign' / 'diagrams'
OUT_DIR = ROOT / 'docs' / 'multisite-redesign' / 'reports' / 'evidence'
CHROME_PATHS = [
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
]


def parse_style(style_str):
    out = {}
    for part in (style_str or '').split(';'):
        if '=' in part:
            k, v = part.split('=', 1)
            out[k.strip()] = v.strip()
        elif part.strip():
            out[part.strip()] = '1'
    return out


def find_browser():
    for p in CHROME_PATHS:
        if Path(p).exists():
            return p
    raise RuntimeError('No Chrome or Edge executable found for headless rendering')


def slugify(name):
    return re.sub(r'[^A-Za-z0-9]+', '_', (name or '').strip()).strip('_')


def render_model_svg(mgm, page_name=''):
    pw = int(float(mgm.attrib.get('pageWidth', '1560')))
    ph = int(float(mgm.attrib.get('pageHeight', '1040')))
    cells = list(mgm.findall('.//mxCell'))
    nodes = {}
    vertices = []
    edges = []

    raw_geom = {}
    parents = {}
    for c in cells:
        cid = c.attrib.get('id')
        if not cid:
            continue
        parents[cid] = c.attrib.get('parent', '1')
        g = c.find('mxGeometry')
        if g is not None and g.attrib.get('relative') != '1':
            raw_geom[cid] = (
                float(g.attrib.get('x', '0')),
                float(g.attrib.get('y', '0')),
                float(g.attrib.get('width', '0')),
                float(g.attrib.get('height', '0')),
            )

    def abs_pos(cid):
        if cid in nodes:
            return nodes[cid]
        x, y, w, h = raw_geom.get(cid, (0.0, 0.0, 0.0, 0.0))
        par = parents.get(cid, '1')
        if par not in ('0', '1', None) and par in raw_geom:
            px, py, _, _ = abs_pos(par)
            x += px
            y += py
        nodes[cid] = (x, y, w, h)
        return nodes[cid]

    for c in cells:
        cid = c.attrib.get('id')
        if c.attrib.get('vertex') == '1' and cid in raw_geom:
            box = abs_pos(cid)
            vertices.append((c, box))
        elif c.attrib.get('edge') == '1':
            edges.append(c)

    max_x = max([pw] + [b[0] + b[2] + 36 for _, b in vertices])
    max_y = max([ph] + [b[1] + b[3] + 36 for _, b in vertices])
    w_svg = int(math.ceil(max_x))
    h_svg = int(math.ceil(max_y))

    svg_parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w_svg}" height="{h_svg}" viewBox="0 0 {w_svg} {h_svg}" style="background:#ffffff;font-family:Segoe UI,Arial,sans-serif;">',
        '<defs>',
        '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#475569"/></marker>',
        '<marker id="arrow-blue" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/></marker>',
        '<marker id="arrow-green" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#16a34a"/></marker>',
        '<marker id="arrow-amber" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#d97706"/></marker>',
        '<marker id="arrow-red" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#dc2626"/></marker>',
        '</defs>',
    ]

    for c, (x, y, w, h) in vertices:
        st = parse_style(c.attrib.get('style', ''))
        val = html.unescape(c.attrib.get('value', '') or '').replace('<br>', '<br/>').replace('&nbsp;', ' ')
        fill = st.get('fillColor', '#ffffff')
        stroke = st.get('strokeColor', '#64748b')
        if fill == 'none':
            fill = 'transparent'
        if stroke == 'none':
            stroke = 'transparent'
        rx = '8' if st.get('rounded') == '1' else '0'
        dash = 'stroke-dasharray="7 5"' if st.get('dashed') == '1' else ''
        fsize = st.get('fontSize', '13')
        fcolor = st.get('fontColor', '#1e293b')
        bold = 'font-weight:700;' if st.get('fontStyle') in ('1', '3') else 'font-weight:500;'
        align = st.get('align', 'center')
        valign = st.get('verticalAlign', 'middle')
        top_pad = int(float(st.get('spacingTop', '4')))

        svg_parts.append(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx}" ry="{rx}" '
            f'fill="{fill}" stroke="{stroke}" stroke-width="1.6" {dash}/>'
        )
        if val.strip():
            txt_html = html.escape(val).replace('\n', '<br/>') if ('<' not in val and '>' not in val) else val
            flex_align = 'flex-start' if valign == 'top' else ('flex-end' if valign == 'bottom' else 'center')
            just = 'flex-start' if align == 'left' else ('flex-end' if align == 'right' else 'center')
            svg_parts.append(
                f'<foreignObject x="{x + 6:.1f}" y="{y + 4:.1f}" width="{max(10.0, w - 12):.1f}" height="{max(10.0, h - 8):.1f}">'
                f'<div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%;display:flex;align-items:{flex_align};justify-content:{just};'
                f'text-align:{align};font-size:{fsize}px;line-height:1.28;color:{fcolor};{bold};padding-top:{top_pad if valign=="top" else 0}px;box-sizing:border-box;word-break:break-word;">'
                f'<div>{txt_html}</div></div></foreignObject>'
            )

    placed_labels = []

    for e in edges:
        st = parse_style(e.attrib.get('style', ''))
        stroke = st.get('strokeColor', '#475569')
        if stroke == 'none':
            stroke = '#475569'
        sw = st.get('strokeWidth', '1.7')
        dash = 'stroke-dasharray="6 4"' if st.get('dashed') == '1' else ''
        src_id = e.attrib.get('source')
        tgt_id = e.attrib.get('target')
        pts = []
        g = e.find('mxGeometry')
        if src_id and src_id in nodes:
            sx, sy, sw_b, sh_b = nodes[src_id]
            pts.append((sx + sw_b / 2.0, sy + sh_b / 2.0))
        if g is not None:
            sp = g.find('mxPoint[@as="sourcePoint"]')
            if sp is not None and not pts:
                pts.append((float(sp.attrib['x']), float(sp.attrib['y'])))
            for mp in g.findall('./Array[@as="points"]/mxPoint'):
                pts.append((float(mp.attrib['x']), float(mp.attrib['y'])))
            tp = g.find('mxPoint[@as="targetPoint"]')
            if tp is not None and not (tgt_id and tgt_id in nodes):
                pts.append((float(tp.attrib['x']), float(tp.attrib['y'])))
        if tgt_id and tgt_id in nodes:
            tx, ty, tw_b, th_b = nodes[tgt_id]
            pts.append((tx + tw_b / 2.0, ty + th_b / 2.0))

        if len(pts) >= 2 and src_id in nodes:
            sx, sy, sw_b, sh_b = nodes[src_id]
            nx, ny = pts[1]
            cx, cy = pts[0]
            dx, dy = nx - cx, ny - cy
            if abs(dx) > 0.1 or abs(dy) > 0.1:
                tx_s = (sw_b / 2.0) / abs(dx) if abs(dx) > 0.1 else 1e9
                ty_s = (sh_b / 2.0) / abs(dy) if abs(dy) > 0.1 else 1e9
                t = min(tx_s, ty_s, 1.0)
                pts[0] = (cx + dx * t, cy + dy * t)
        if len(pts) >= 2 and tgt_id in nodes:
            tx, ty, tw_b, th_b = nodes[tgt_id]
            px, py = pts[-2]
            cx, cy = pts[-1]
            dx, dy = px - cx, py - cy
            if abs(dx) > 0.1 or abs(dy) > 0.1:
                tx_t = (tw_b / 2.0) / abs(dx) if abs(dx) > 0.1 else 1e9
                ty_t = (th_b / 2.0) / abs(dy) if abs(dy) > 0.1 else 1e9
                t = min(tx_t, ty_t, 1.0)
                pts[-1] = (cx + dx * t, cy + dy * t)

        if len(pts) >= 2:
            d_str = ' '.join([('M' if i == 0 else 'L') + f' {px:.1f} {py:.1f}' for i, (px, py) in enumerate(pts)])
            arr_id = 'arrow'
            if stroke == '#2563eb':
                arr_id = 'arrow-blue'
            elif stroke == '#16a34a':
                arr_id = 'arrow-green'
            elif stroke in ('#d97706', '#b45309'):
                arr_id = 'arrow-amber'
            elif stroke == '#dc2626':
                arr_id = 'arrow-red'
            end_m = f'marker-end="url(#{arr_id})"' if st.get('endArrow', 'block') != 'none' else ''
            start_m = f'marker-start="url(#{arr_id})"' if st.get('startArrow') in ('block', 'classic') else ''
            svg_parts.append(f'<path d="{d_str}" fill="none" stroke="{stroke}" stroke-width="{sw}" {dash} {start_m} {end_m}/>')
            val = html.unescape(e.attrib.get('value', '') or '')
            if val.strip():
                t_rel = 0.5
                dx_off, dy_off = 0.0, 0.0
                if g is not None:
                    if 'x' in g.attrib:
                        t_rel = max(0.12, min(0.88, (float(g.attrib['x']) + 1.0) / 2.0))
                    if 'y' in g.attrib:
                        dy_off = float(g.attrib['y'])
                # Compute polyline length interpolation
                segs = []
                total_len = 0.0
                for si in range(len(pts) - 1):
                    sl = math.hypot(pts[si + 1][0] - pts[si][0], pts[si + 1][1] - pts[si][1])
                    segs.append((pts[si], pts[si + 1], sl))
                    total_len += sl
                target_d = total_len * t_rel
                acc = 0.0
                mx, my = pts[0]
                for p0, p1, sl in segs:
                    if acc + sl >= target_d and sl > 0:
                        frac = (target_d - acc) / sl
                        mx = p0[0] + (p1[0] - p0[0]) * frac + dx_off
                        my = p0[1] + (p1[1] - p0[1]) * frac + dy_off
                        break
                    acc += sl
                pw_box = max(56.0, len(val) * 6.3 + 14.0)
                # Search collision-free offset vertically
                for step in range(8):
                    cand_y = my + (0 if step == 0 else ((-1 if step % 2 else 1) * ((step + 1) // 2) * 21))
                    if not any(abs(mx - ox) < (pw_box + ow) * 0.52 and abs(cand_y - oy) < 20 for ox, oy, ow in placed_labels):
                        my = cand_y
                        break
                placed_labels.append((mx, my, pw_box))
                svg_parts.append(
                    f'<rect x="{mx - pw_box / 2.0:.1f}" y="{my - 10:.1f}" width="{pw_box:.1f}" height="20" rx="4" fill="#ffffff" fill-opacity="0.96" stroke="#e2e8f0" stroke-width="0.7"/>'
                    f'<text x="{mx:.1f}" y="{my + 4:.1f}" text-anchor="middle" font-size="10.8" font-weight="600" fill="{stroke}">{html.escape(val)}</text>'
                )

    svg_parts.append('</svg>')
    return '\n'.join(svg_parts), w_svg, h_svg


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    browser = find_browser()
    files = sorted(DIAGRAMS_DIR.glob('*.drawio'))
    rendered = []
    tmp_dir = ROOT / 'results' / 'multisite' / 'tmp-drawio-html'
    tmp_dir.mkdir(parents=True, exist_ok=True)
    try:
        for f in files:
            root = ET.parse(f).getroot()
            diagrams = root.findall('.//diagram')
            if not diagrams:
                mgm = root.find('.//mxGraphModel')
                if mgm is not None:
                    diagrams = [ET.Element('diagram', {'name': f.stem})]
                    diagrams[0].append(mgm)
            for idx, diag in enumerate(diagrams):
                mgm = diag.find('.//mxGraphModel')
                if mgm is None:
                    continue
                dname = diag.attrib.get('name') or f'{f.stem}_{idx+1}'
                slug = slugify(dname) if len(diagrams) > 1 or f.stem == 'TEDUH_MULTI_SITE' else f.stem
                svg_str, w_svg, h_svg = render_model_svg(mgm, dname)
                html_path = tmp_dir / f'{slug}.html'
                png_path = OUT_DIR / f'diagram_{slug}.png'
                html_doc = f'<!doctype html><html><body style="margin:0;padding:0;background:#fff;overflow:hidden;">{svg_str}</body></html>'
                html_path.write_text(html_doc, encoding='utf-8')
                subprocess.run(
                    [
                        browser,
                        '--headless=new',
                        '--disable-gpu',
                        '--no-sandbox',
                        f'--window-size={w_svg},{h_svg}',
                        '--force-device-scale-factor=1.5',
                        f'--screenshot={png_path}',
                        html_path.as_uri(),
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                rendered.append({'drawio': f.name, 'page': dname, 'png': png_path.name, 'width': w_svg, 'height': h_svg})
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    print(f'RENDERED {len(rendered)} DIAGRAM PAGES:', [r['png'] for r in rendered])


if __name__ == '__main__':
    main()
