import StyleExperience from "../../../StyleExperience";

export default async function StylePage({ params, searchParams }: {
  params: Promise<{ resumeId: string }>;
  searchParams: Promise<{ template?: string }>;
}) {
  const { resumeId } = await params;
  const { template } = await searchParams;
  return <StyleExperience key={resumeId} styleResumeId={resumeId} template={template} />;
}
