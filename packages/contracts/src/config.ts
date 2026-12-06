export type SkinId = "dark-tech" | "light-minimal" | "high-saturation";
export type TemplateId = "cyber-creator-v1" | "pixel-world-v1" | "warm-v1" | "warm-macaron-v1" | "minimal-v1" | "bold-v1";
export type PaletteTone = "cool" | "neutral" | "warm" | "vivid";
export type JobRole = "ui-ux-designer" | "frontend-creative-developer" | "brand-motion-copy";

/** Four continuous scores; PChoice preserves the four-way visual tone choice. */
export type StyleVector = Readonly<{
  E: number;
  K: number;
  P: number;
  S: number;
  PChoice: PaletteTone;
}>;

export type MarqueeItem = string | Readonly<{ label: string; image: string }>;

export type MarqueeConfig = Readonly<{
  direction: "left" | "right";
  speed: number;
  bindToScroll: boolean;
  rows: number;
  tileSize: number;
  pauseOnHover: boolean;
  items?: readonly MarqueeItem[];
}>;

export type ProjectCard = Readonly<{
  id: string;
  index: string;
  title: string;
  category: string;
  year: string;
  description: string;
  tags: readonly string[];
  visual: "mint" | "lilac" | "peach";
  image?: string;
  link?: string;
  /** 作品卡片对应的简历原文摘录（可选），详情页按需展示。 */
  sourceText?: string;
}>;

export type StackedCardsConfig = Readonly<{
  scaleStep: number;
  offsetStep: number;
  stickyTop: number;
  layout: "center" | "offset" | "fan";
  cardRadius: number;
  enableTilt: boolean;
  autoPlay: boolean;
}>;

/** Confirmed, source-free resume modules. Empty arrays mean the module has no display content. */
export type ResumeFact = Readonly<{ key: string; label: string; value: string }>;
export type ResumeEntry = Readonly<{ title: string; details: string; facts: readonly ResumeFact[] }>;
export type StructuredResumeV1 = Readonly<{
  version: "resume-v1";
  basicInfo: readonly ResumeFact[];
  jobIntent: readonly ResumeFact[];
  selfEvaluation: readonly ResumeEntry[];
  education: readonly ResumeEntry[];
  workExperience: readonly ResumeEntry[];
  projects: readonly ResumeEntry[];
  awards: readonly ResumeEntry[];
  campusExperience: readonly ResumeEntry[];
  skills: readonly ResumeEntry[];
  other: readonly ResumeEntry[];
}>;

export type ResumeModuleKindV2 = 'basicInfo' | 'jobIntent' | 'selfEvaluation' | 'education' | 'workExperience' | 'projects' | 'awards' | 'campusExperience' | 'skills' | 'other';
export type PresentationHighlight = {
  id: string;
  type: 'campus-metric' | 'award-total' | 'award-tier';
  label: string;
  value: string;
  unit: string;
  level?: string;
};
export type ResumeDisplayItem = ResumeEntry & Readonly<{ itemId: string; supplement: Readonly<{ text: string; links: readonly { label: string; url: string }[]; images: readonly { imageId: string; caption: string }[] }>; /** 条目对应的简历原文摘录（可选），详情页按需展示。 */ sourceText?: string; presentationHighlights?: readonly PresentationHighlight[] }>;
export type StructuredResumeV2 = Readonly<{ version: 'resume-v2'; sections: readonly { kind: ResumeModuleKindV2; items: readonly ResumeDisplayItem[] }[] }>;
export type StructuredResumeV3 = Readonly<{ version: 'resume-v3'; sections: readonly { kind: ResumeModuleKindV2; order: number; items: readonly (ResumeDisplayItem & {order:number})[] }[] }>;

/** Three sections of mock resume content, held locally in config.json. */
export type ResumeContent = Readonly<{
  profile: Readonly<{
    name: string;
    role: string;
    location: string;
    availability: string;
    intro: string;
    summary: string;
    email: string;
  }>;
  expertise: Readonly<{
    eyebrow: string;
    headline: string;
    summary: string;
    skills: readonly string[];
    disciplines: readonly string[];
  }>;
  projects: readonly ProjectCard[];
  workExperience?: readonly string[];
  campusExperience?: readonly string[];
  education?: readonly string[];
  resume?: StructuredResumeV1 | StructuredResumeV2 | StructuredResumeV3;
  sourceRefs?: Readonly<Record<string, Readonly<{ page: number; excerpt: string }>>>;
}>;

export type PublicResume = Readonly<{ filename: string; dataUrl: string }>;

/** The JSON-controlled renderer contract. No React or executable code in it. */
export type DesignConfig = Readonly<{
  styleVector: StyleVector;
  skin: SkinId;
  marquee: MarqueeConfig;
  stackedCards: StackedCardsConfig;
  content: ResumeContent;
  /** Session-scoped asset in preview; embedded image in saved projects. */
  /** Web-only: original PDF attached to the generated portfolio for visitor download. */
  publicResume?: PublicResume;
  heroArtwork?: Readonly<{ assetUrl: string; styleId: string; alt: string; cutoutAssetUrl?: string }>;
}>;

/** 暖调马卡龙等新模板的可选首页照片；由 Web 侧注入，Agent 不产出该字段。 */
export type HeroPhoto = Readonly<{ assetUrl: string; alt: string }>;

export type DesignConfigV4 = DesignConfig & Readonly<{
  templateId: TemplateId;
  content: ResumeContent & Readonly<{ resume: StructuredResumeV3 }>;
  heroPhoto?: HeroPhoto;
}>;
