import { portfolioLinkedText } from "./portfolioLinkedText";
import {PixelPointerTrail} from "./PixelPointerTrail";
import {usePixelFont} from "../lib/usePixelFont";
import {pixelFontHeadingText} from "../lib/pixelFontLabels.mjs";
import { useRef, useState, type ReactNode } from "react";
import { PixelEnglishLabel } from "./PixelEnglishLabel";
import { PixelGazePortrait } from "./PixelGazePortrait";
import { usePixelMotionPreference, usePixelParallax } from "../lib/usePixelMotion";
import type { DesignConfigV4 } from "../../../../packages/contracts/src/config";

export function PixelHero({ name, role, intro, artwork, defaultPortraitUrl, children, gazeDisabled = false, parallaxEnabled = false }: {
  name: string; role?: string; intro: string; artwork?: DesignConfigV4["heroArtwork"];
  defaultPortraitUrl: string; children?: ReactNode; gazeDisabled?: boolean;
  /** 地台视差开关；由页面按动效偏好统一下发，模板样张默认关闭 */
  parallaxEnabled?: boolean;
}) {
  const interactionRef = useRef<HTMLElement>(null);
  const [failedPortrait, setFailedPortrait] = useState<string | null>(null);
  usePixelParallax(interactionRef, parallaxEnabled);
  const portrait = artwork?.assetUrl;
  const showPortrait = portrait && (/^\/api\/hero-assets\/[a-f0-9-]{36}$/i.test(portrait) ||
    /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(portrait)) && failedPortrait !== portrait;
  return <section ref={interactionRef} id="top" data-pixel-chapter="top" className="pixel-hero pixel-width">
    <div className="pixel-hero-copy">
      {role && <p className="pixel-role">{portfolioLinkedText(role)}</p>}
      <h1 tabIndex={-1}>{name}</h1>
      <PixelEnglishLabel text="Personal Portfolio" />
    </div>
    {children}
    <div className="pixel-stage">
      <div className="pixel-stage-grid" aria-hidden="true" />
      <div className="pixel-speech pixel-label" aria-hidden="true">你好！<i /></div>
      <PixelGazePortrait interactionRef={interactionRef} disabled={gazeDisabled} src={showPortrait ? portrait : defaultPortraitUrl}
        alt={showPortrait ? artwork?.alt || "个人像素头像" : "像素世界风默认角色"}
        onError={showPortrait ? () => setFailedPortrait(portrait) : undefined} />
    </div>
    {intro && <p className="pixel-hero-intro pixel-copy">{portfolioLinkedText(intro)}</p>}
    <p className="pixel-press pixel-label" aria-hidden="true">▼ 向下滚动</p>
  </section>;
}

/** The template picker shares the real hero, with no uploaded photo or project body. */
export function PixelTemplatePreview({ name, intro }: { name: string; intro: string }) {
  const displayName = name.trim() || "你的名字";
  const motion=usePixelMotionPreference();
  usePixelFont(pixelFontHeadingText({content:{profile:{name:displayName}}}));
  return <div className="pixel-world pixel-template-preview" data-testid="pixel-template-preview">
    <PixelPointerTrail enabled={motion.fine && !motion.reduced}/>
    <div className="pixel-header"><div className="pixel-header-inner pixel-width">
      <span className="pixel-brand pixel-label"><span aria-hidden="true" />{displayName}</span>
      <span className="pixel-label">PIXEL WORLD</span>
    </div></div>
    <PixelHero name={displayName} intro={intro.trim() || "用你的经历，讲述自己的故事。"}
      defaultPortraitUrl="/pixel-world-base.svg" />
  </div>;
}
