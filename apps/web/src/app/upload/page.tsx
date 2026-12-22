"use client";

import Link from "next/link";
import { ResumeUpload } from "../../components/ResumeUpload";
import { ProofButton, WorkflowChrome } from "../../components/BuilderChrome";

export default function UploadPage() {
  return <ResumeUpload renderLayout={(content, parsing, cancel) =>
    <WorkflowChrome phase="upload"
      action={parsing ? <ProofButton onClick={cancel}>回到上一步</ProofButton>
        : <Link className="proof-button" href="/">← 返回首页</Link>}>
      {content}
    </WorkflowChrome>} />;
}
