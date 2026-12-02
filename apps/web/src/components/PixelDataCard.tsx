import type { CSSProperties } from "react";
import type { PresentationHighlight } from "../../../../packages/contracts/src/config";

/**
 * 已确认成果数据卡片：非 award-tier 的指标进网格（数字走像素字体，供数字滚动读取 data-count/data-unit），
 * award-tier 进条形图，条长为该层占各层总和的比例（总和为 0 时为 0%，不出现 NaN）。
 */
export function PixelDataCard({ highlights }: { highlights: readonly PresentationHighlight[] }) {
  const metrics = highlights.filter(highlight => highlight.type !== "award-tier");
  const tiers = highlights.filter(highlight => highlight.type === "award-tier");
  const tierTotal = tiers.reduce((sum, tier) => sum + Number(tier.value), 0);
  return <figure className="pixel-data" aria-label="已确认成果">
    {metrics.length > 0 && <dl className="pixel-metrics">{metrics.map(highlight =>
      <div key={highlight.id}><dt>{highlight.label}</dt>
        <dd className="pixel-label" data-count={highlight.value} data-unit={highlight.unit} aria-label={highlight.value + highlight.unit}>
          {highlight.value}{highlight.unit}</dd></div>)}</dl>}
    {tiers.length > 0 && <div className="pixel-bars">{tiers.map(highlight =>
      <div key={highlight.id} className="pixel-bar">
        <span>{highlight.level}</span>
        <b aria-hidden="true"><i style={{ "--share": `${tierTotal ? Math.round(Number(highlight.value) / tierTotal * 100) : 0}%` } as CSSProperties} /></b>
        <span>{highlight.value}{highlight.unit}</span>
      </div>)}</div>}
  </figure>;
}
