"""Academic Indonesian DOCX builder for TEDUH Revision 2 P1-P5 (5 meetings, 6 reports) submission reports."""

import re
from pathlib import Path
from PIL import Image
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn

NAVY_DARK = RGBColor(0x0F, 0x17, 0x2A)
BLUE_ACCENT = RGBColor(0x1E, 0x3A, 0x8A)
TEAL_DARK = RGBColor(0x13, 0x4E, 0x4A)
INK_BODY = RGBColor(0x1E, 0x29, 0x3B)
INK_MUTED = RGBColor(0x47, 0x55, 0x69)


def set_cell_bg(cell, hex_color: str):
    """Apply flat background fill to a DOCX table cell."""
    shading = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{hex_color}"/>')
    cell._tc.get_or_add_tcPr().append(shading)


def set_row_cant_split(row):
    """Prevent a table row from splitting across a Word page break."""
    trPr = row._tr.get_or_add_trPr()
    trPr.append(OxmlElement('w:cantSplit'))


def set_row_header(row):
    """Repeat a table header row automatically if a table spans multiple pages."""
    trPr = row._tr.get_or_add_trPr()
    trPr.append(OxmlElement('w:tblHeader'))


def set_table_borders(table, border_hex='CBD5E1', header_hex='1E3A8A'):
    """Apply clean academic horizontal borders to tables."""
    tblPr = table._tbl.tblPr
    borders = parse_xml(
        f'<w:tblBorders {nsdecls("w")}>'
        f'<w:top w:val="single" w:sz="6" w:space="0" w:color="{header_hex}"/>'
        f'<w:bottom w:val="single" w:sz="8" w:space="0" w:color="{header_hex}"/>'
        f'<w:insideH w:val="single" w:sz="4" w:space="0" w:color="{border_hex}"/>'
        f'<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>'
        f'</w:tblBorders>'
    )
    tblPr.append(borders)


def add_field(paragraph, field_name: str, font_size=8.5, color=INK_MUTED):
    """Insert a native Word dynamic field such as PAGE or NUMPAGES."""
    run = paragraph.add_run()
    run.font.size = Pt(font_size)
    run.font.color.rgb = color
    fld_begin = parse_xml(r'<w:fldChar %s w:fldCharType="begin"/>' % nsdecls('w'))
    instr = parse_xml(r'<w:instrText %s xml:space="preserve"> %s </w:instrText>' % (nsdecls('w'), field_name))
    fld_sep = parse_xml(r'<w:fldChar %s w:fldCharType="separate"/>' % nsdecls('w'))
    fld_end = parse_xml(r'<w:fldChar %s w:fldCharType="end"/>' % nsdecls('w'))
    run._r.append(fld_begin)
    run._r.append(instr)
    run._r.append(fld_sep)
    run._r.append(fld_end)


def configure_headers_footers(doc: Document, header_title: str):
    """Configure running header and Page X / Y footer on body pages (suppressed on cover)."""
    sec = doc.sections[0]
    sec.top_margin = Inches(0.85)
    sec.bottom_margin = Inches(0.8)
    sec.left_margin = Inches(0.85)
    sec.right_margin = Inches(0.85)
    sec.different_first_page_header_footer = True

    hp = sec.header.paragraphs[0]
    hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    hr = hp.add_run(f'TEDUH Elastic Multi-Site Flash Sale  |  {header_title}')
    hr.font.size = Pt(8.5)
    hr.font.color.rgb = INK_MUTED
    pBdr = parse_xml(f'<w:pBdr {nsdecls("w")}><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr>')
    hp._p.get_or_add_pPr().append(pBdr)

    fp = sec.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    pBdr_f = parse_xml(f'<w:pBdr {nsdecls("w")}><w:top w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr>')
    fp._p.get_or_add_pPr().append(pBdr_f)
    r1 = fp.add_run('Kelompok 1 — Prodi Sistem Informasi UIN Sunan Ampel Site S   |   Halaman ')
    r1.font.size = Pt(8.5)
    r1.font.color.rgb = INK_MUTED
    add_field(fp, 'PAGE')
    r2 = fp.add_run(' dari ')
    r2.font.size = Pt(8.5)
    r2.font.color.rgb = INK_MUTED
    add_field(fp, 'NUMPAGES')


def add_formatted_runs(p, text: str, base_size=10.2, base_color=INK_BODY):
    """Render bold, italic, and monospace code spans cleanly without raw markdown markers."""
    tokens = re.split(r'(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)', text)
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith('**') and tok.endswith('**'):
            inner = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', tok[2:-2]).replace('`', '')
            r = p.add_run(inner)
            r.bold = True
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color
        elif tok.startswith('*') and tok.endswith('*') and len(tok) > 2:
            inner = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', tok[1:-1]).replace('`', '')
            r = p.add_run(inner)
            r.italic = True
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color
        elif tok.startswith('`') and tok.endswith('`'):
            r = p.add_run(tok[1:-1])
            r.font.name = 'Consolas'
            r.font.size = Pt(max(8.5, base_size - 1.0))
            r.font.color.rgb = BLUE_ACCENT
        else:
            clean = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', tok)
            r = p.add_run(clean)
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color


def add_cover_page(doc: Document, meta: dict):
    """Build Page 1 formal academic cover followed by an explicit page break."""
    p_top = doc.add_paragraph()
    p_top.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_top.paragraph_format.space_before = Pt(18)
    p_top.paragraph_format.space_after = Pt(4)
    r_inst = p_top.add_run('PROGRAM STUDI SISTEM INFORMASI\nFAKULTAS SAINS DAN TEKNOLOGI\nUIN SUNAN AMPEL')
    r_inst.bold = True
    r_inst.font.size = Pt(13)
    r_inst.font.color.rgb = NAVY_DARK

    p_course = doc.add_paragraph()
    p_course.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_course.paragraph_format.space_before = Pt(22)
    p_course.paragraph_format.space_after = Pt(6)
    rc = p_course.add_run('LAPORAN TUGAS MATA KULIAH CLOUD COMPUTING (SEMESTER 5)')
    rc.bold = True
    rc.font.size = Pt(11)
    rc.font.color.rgb = BLUE_ACCENT

    p_badge = doc.add_paragraph()
    p_badge.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_badge.paragraph_format.space_before = Pt(8)
    p_badge.paragraph_format.space_after = Pt(8)
    rb = p_badge.add_run(meta['meeting_label'].upper())
    rb.bold = True
    rb.font.size = Pt(12)
    rb.font.color.rgb = TEAL_DARK

    p_title = doc.add_paragraph()
    p_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_title.paragraph_format.space_before = Pt(6)
    p_title.paragraph_format.space_after = Pt(10)
    rt = p_title.add_run(meta['title'])
    rt.bold = True
    rt.font.size = Pt(20)
    rt.font.color.rgb = NAVY_DARK

    p_sub = doc.add_paragraph()
    p_sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_sub.paragraph_format.space_after = Pt(22)
    rs = p_sub.add_run(meta['subtitle'])
    rs.italic = True
    rs.font.size = Pt(11.5)
    rs.font.color.rgb = INK_MUTED

    rows = meta.get('cover_rows') or [
        ('Topik Proyek', 'TEDUH Elastic Multi-Site Flash Sale E-Commerce (Site J & Site S)'),
        ('Kelompok Penyusun', 'Kelompok 1 — Sistem Informasi'),
        ('Anggota Kelompok', 'Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho'),
        ('Dosen Pengampu', 'Pak Yasin'),
        ('Konfigurasi Cluster', 'Project: teduh-multisite & teduh-2host | Default: 3 Shards Active (a, b, c) + Zone Recovery'),
        ('Status Verifikasi', meta['honest_status']),
        ('Tanggal Laporan', meta.get('compile_date', '11 Desember 2026')),
    ]
    tbl = doc.add_table(rows=len(rows), cols=2)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    set_table_borders(tbl, border_hex='CBD5E1', header_hex='0F172A')
    for idx, (k, v) in enumerate(rows):
        row = tbl.rows[idx]
        set_row_cant_split(row)
        c0, c1 = row.cells[0], row.cells[1]
        c0.width = Inches(2.1)
        c1.width = Inches(4.5)
        set_cell_bg(c0, 'EFF6FF' if idx % 2 == 0 else 'F8FAFC')
        set_cell_bg(c1, 'FFFFFF' if idx % 2 == 0 else 'F8FAFC')
        p0 = c0.paragraphs[0]
        p0.paragraph_format.space_before = Pt(4)
        p0.paragraph_format.space_after = Pt(4)
        rk = p0.add_run(k)
        rk.bold = True
        rk.font.size = Pt(9.5)
        rk.font.color.rgb = NAVY_DARK
        p1 = c1.paragraphs[0]
        p1.paragraph_format.space_before = Pt(4)
        p1.paragraph_format.space_after = Pt(4)
        rv = p1.add_run(v)
        rv.font.size = Pt(9.5)
        rv.font.color.rgb = INK_BODY

    p_foot = doc.add_paragraph()
    p_foot.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_foot.paragraph_format.space_before = Pt(28)
    rf = p_foot.add_run(
        'Seluruh angka kinerja, topologi kontainer, dan hasil uji pemulihan dalam laporan ini '
        'bersumber langsung dari berkas artefak terukur di repositori lokal tanpa fabrikasi metrik.'
    )
    rf.italic = True
    rf.font.size = Pt(9.0)
    rf.font.color.rgb = INK_MUTED
    doc.add_page_break()


def add_shaded_block(doc: Document, lines_text: str, is_code=False, justify=False):
    """Render either a shaded code block or shaded callout block with cantSplit."""
    tbl = doc.add_table(rows=1, cols=1)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    row = tbl.rows[0]
    set_row_cant_split(row)
    cell = row.cells[0]
    cell.width = Inches(6.7)
    set_cell_bg(cell, 'F8FAFC' if is_code else 'EFF6FF')
    accent = '64748B' if is_code else '1E3A8A'
    tcPr = cell._tc.get_or_add_tcPr()
    tcBorders = parse_xml(
        f'<w:tcBorders {nsdecls("w")}>'
        f'<w:left w:val="single" w:sz="18" w:space="6" w:color="{accent}"/>'
        f'<w:top w:val="single" w:sz="4" w:space="4" w:color="E2E8F0"/>'
        f'<w:right w:val="single" w:sz="4" w:space="4" w:color="E2E8F0"/>'
        f'<w:bottom w:val="single" w:sz="4" w:space="4" w:color="E2E8F0"/>'
        f'</w:tcBorders>'
    )
    tcPr.append(tcBorders)
    p = cell.paragraphs[0]
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(4)
    if justify and not is_code:
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    if is_code:
        r = p.add_run(lines_text)
        r.font.name = 'Consolas'
        r.font.size = Pt(8.2)
        r.font.color.rgb = NAVY_DARK
    else:
        clean_alert = (
            lines_text
            .replace('[!IMPORTANT]', '**PENTING —**')
            .replace('[!CAUTION]', '**PERINGATAN KRITIS —**')
            .replace('[!WARNING]', '**PERHATIAN —**')
            .replace('[!NOTE]', '**CATATAN —**')
        )
        add_formatted_runs(p, clean_alert, base_size=9.5, base_color=NAVY_DARK)
    sp = doc.add_paragraph()
    sp.paragraph_format.space_before = Pt(0)
    sp.paragraph_format.space_after = Pt(4)


def md_to_academic_docx(md_text: str, out_docx_path: Path, evidence_dir: Path, meta: dict):
    """Convert structured Indonesian Markdown source + cover metadata into a publication-grade DOCX."""
    doc = Document()
    if meta.get('no_header_footer'):
        sec = doc.sections[0]
        sec.top_margin = Inches(0.85)
        sec.bottom_margin = Inches(0.8)
        sec.left_margin = Inches(0.85)
        sec.right_margin = Inches(0.85)
    else:
        configure_headers_footers(doc, meta['short_header'])

    style_normal = doc.styles['Normal']
    style_normal.font.name = 'Calibri'
    style_normal.font.size = Pt(10.2)
    style_normal.font.color.rgb = INK_BODY

    add_cover_page(doc, meta)

    lines = md_text.splitlines()
    i = 0
    in_code = False
    code_buf = []
    if not meta.get('preserve_top_headings'):
        while i < len(lines) and not lines[i].startswith('## '):
            i += 1

    while i < len(lines):
        line = lines[i]

        if line.strip().startswith('```'):
            if not in_code:
                in_code = True
                code_buf = []
            else:
                in_code = False
                add_shaded_block(doc, '\n'.join(code_buf), is_code=True)
            i += 1
            continue

        if in_code:
            code_buf.append(line)
            i += 1
            continue

        # Image with caption ![alt](path)
        m_img = re.match(r'^!\[([^\]]*)\]\(([^)]+)\)', line.strip())
        if m_img:
            alt, rel_path = m_img.group(1), m_img.group(2)
            cand = Path(rel_path).name
            img_path = (evidence_dir / cand).resolve()
            if img_path.exists():
                p_img = doc.add_paragraph()
                p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p_img.paragraph_format.space_before = Pt(6)
                p_img.paragraph_format.space_after = Pt(2)
                p_img.paragraph_format.keep_with_next = True
                max_w = 2.9 if 'mobile' in img_path.name else 6.4
                with Image.open(img_path) as im:
                    w_px, h_px = im.size
                aspect = h_px / max(1, w_px)
                target_w = max_w
                # Ensure very tall screenshots never push caption off page (max height 5.0 in)
                if target_w * aspect > 5.0:
                    target_w = 5.0 / aspect
                p_img.add_run().add_picture(str(img_path), width=Inches(target_w))
                if alt:
                    p_cap = doc.add_paragraph()
                    p_cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    p_cap.paragraph_format.space_after = Pt(8)
                    rc = p_cap.add_run(alt)
                    rc.italic = True
                    rc.bold = True
                    rc.font.size = Pt(8.8)
                    rc.font.color.rgb = INK_MUTED
            i += 1
            continue

        # Markdown table with repeating header and cantSplit rows
        if line.strip().startswith('|') and i + 1 < len(lines) and re.match(r'^\s*\|[\s:\-\|]+\|\s*$', lines[i + 1]):
            table_lines = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                table_lines.append(lines[i])
                i += 1
            rows_data = []
            for idx_t, tline in enumerate(table_lines):
                if idx_t == 1:
                    continue
                rows_data.append([c.strip() for c in tline.strip().strip('|').split('|')])
            if rows_data:
                ncols = max(len(r) for r in rows_data)
                tbl = doc.add_table(rows=len(rows_data), cols=ncols)
                tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
                set_table_borders(tbl)
                for r_idx, r_vals in enumerate(rows_data):
                    row = tbl.rows[r_idx]
                    set_row_cant_split(row)
                    if r_idx == 0:
                        set_row_header(row)
                    for c_idx in range(ncols):
                        val = r_vals[c_idx] if c_idx < len(r_vals) else ''
                        cell = row.cells[c_idx]
                        p = cell.paragraphs[0]
                        p.paragraph_format.space_before = Pt(3)
                        p.paragraph_format.space_after = Pt(3)
                        if r_idx == 0:
                            set_cell_bg(cell, '0F172A')
                            r = p.add_run(re.sub(r'[*`]', '', val))
                            r.bold = True
                            r.font.size = Pt(8.6)
                            r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
                        else:
                            if r_idx % 2 == 0:
                                set_cell_bg(cell, 'F8FAFC')
                            add_formatted_runs(p, val, base_size=8.4, base_color=INK_BODY)
                sp = doc.add_paragraph()
                sp.paragraph_format.space_before = Pt(0)
                sp.paragraph_format.space_after = Pt(4)
            continue

        # Explicit bold Table Caption (**Tabel X.Y ...**) keeps attached to table below
        if re.match(r'^\*\*Tabel\s+\d+\.\d+', line.strip()):
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(6)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.keep_with_next = True
            add_formatted_runs(p, line.strip(), base_size=9.2, base_color=NAVY_DARK)
            i += 1
            continue

        if line.startswith('# '):
            p = doc.add_paragraph(style='Heading 1')
            p.paragraph_format.space_before = Pt(16)
            p.paragraph_format.space_after = Pt(6)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(re.sub(r'[*`]', '', line[2:].strip()))
            r.bold = True
            r.font.size = Pt(16)
            r.font.color.rgb = BLUE_ACCENT
        elif line.startswith('## '):
            p = doc.add_paragraph(style='Heading 1')
            p.paragraph_format.space_before = Pt(13)
            p.paragraph_format.space_after = Pt(5)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(re.sub(r'[*`]', '', line[3:].strip()))
            r.bold = True
            r.font.size = Pt(13.5)
            r.font.color.rgb = NAVY_DARK
        elif line.startswith('### '):
            p = doc.add_paragraph(style='Heading 2')
            p.paragraph_format.space_before = Pt(9)
            p.paragraph_format.space_after = Pt(3)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(re.sub(r'[*`]', '', line[4:].strip()))
            r.bold = True
            r.font.size = Pt(11.2)
            r.font.color.rgb = BLUE_ACCENT
        elif line.startswith('#### '):
            p = doc.add_paragraph(style='Heading 3')
            p.paragraph_format.space_before = Pt(7)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(re.sub(r'[*`]', '', line[5:].strip()))
            r.bold = True
            r.font.size = Pt(10.4)
            r.font.color.rgb = TEAL_DARK
        elif line.strip() == '---':
            pass
        elif line.startswith('> '):
            q_buf = [line[2:].strip()]
            i += 1
            while i < len(lines) and lines[i].startswith('> '):
                q_buf.append(lines[i][2:].strip())
                i += 1
            add_shaded_block(doc, ' '.join(q_buf), is_code=False, justify=bool(meta.get('justify_body')))
            continue
        elif re.match(r'^[-*]\s+', line.strip()) or re.match(r'^\d+\.\s+', line.strip()):
            indent = len(line) - len(line.lstrip())
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Inches(0.24 + (0.2 if indent >= 2 else 0))
            p.paragraph_format.space_before = Pt(1.5)
            p.paragraph_format.space_after = Pt(2.2)
            if meta.get('justify_body'):
                p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
            st = line.strip()
            add_formatted_runs(p, ('• ' + st[2:]) if st.startswith(('- ', '* ')) else st, base_size=9.9)
        elif line.strip():
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(4.5)
            p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY if meta.get('justify_body') else WD_ALIGN_PARAGRAPH.LEFT
            add_formatted_runs(p, line.strip(), base_size=10.1)

        i += 1

    out_docx_path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(out_docx_path))
    print(f'DOCX SAVED -> {out_docx_path}')
