// 标题下方的英文像素副标题：纯装饰（对辅助技术隐藏），固定文案走 FusionPixel 子集。
export function PixelEnglishLabel({ text }: { text: string }) {
  return <p className="pixel-en pixel-label" lang="en" aria-hidden="true">{text}</p>;
}
