export const PIXEL_AVATAR_STYLE_ID = "pixel-halfbody-v1";
export const CYBER_AVATAR_STYLE_ID = "cyber-lofi-print-v1";
export const AVATAR_STYLES = [
  { id: CYBER_AVATAR_STYLE_ID, label: "赛博科技个人头像", description: "粉绿霓虹 · 网点套印头像", hint: "低清动漫 / 网点套印" },
  { id: PIXEL_AVATAR_STYLE_ID, label: "个人像素角色", description: "像素世界风 · 半身角色", hint: "固定像素网格 / 半身像" }
] as const;

export function listAvatarStyles(): Array<{ id: string; label: string; description: string }> {
  return AVATAR_STYLES.map(({ id, label, description }) => ({ id, label, description }));
}
