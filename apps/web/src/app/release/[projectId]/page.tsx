import ReleaseExperience from "../../../ReleaseExperience";

export default async function ReleasePage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <ReleaseExperience key={projectId} projectId={projectId} />;
}
