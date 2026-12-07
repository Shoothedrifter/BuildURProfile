// Synthetic Unicode PDF shared by the Web plan and Python graph regressions.
export function twoColumnResumePdf() {
  const rows = [
    [260, 740, '项目经验 PROJECT EXPERIENCE'],
    [260, 500, '教育背景'], [260, 420, '自我评价 SELF EVALUATION'],
    [70, 700, '林青'], [30, 660, '个人信息 PERSONAL INFO'],
    [30, 630, '手 机：'], [95, 630.6, '13924681357'],
    [30, 600, '联系方式 CONTACT INFO'], [30, 575, 'sample@example.test'],
    [260, 710, '2026.01-02: 测试工具开发'], [260, 690, '完成服务监控与数据校验。'],
    [260, 570, '2024.09-12: 示例小程序'], [260, 550, '实现页面与接口，并完成测试。'],
    [260, 480, '示例大学 本科 计算机科学'], [260, 460, '2022.09-2026.06'],
    [260, 400, '重视团队协作与工程质量。']
  ];
  const hex = text => [...text].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const stream = rows.map(([x, y, text]) => `BT /F1 10 Tf ${x} ${y} Td <${hex(text)}> Tj ET`).join('\n');
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfrange <0000> <FFFF> <0000> endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>',
    `<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`
  ];
  let body = '%PDF-1.7\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(body);
}
