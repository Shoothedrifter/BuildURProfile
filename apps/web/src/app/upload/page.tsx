"use client";

import { ResumeUpload } from "../../components/ResumeUpload";
import { ProofButton, WorkflowChrome } from "../../components/BuilderChrome";

export default function UploadPage() {
  return <ResumeUpload renderLayout={(content, parsing, cancel) =>
    <WorkflowChrome phase={parsing ? "confirm" : "upload"}
      action={parsing ? <ProofButton onClick={cancel}>回到上一步</ProofButton>
        : <a className="proof-button" href="/">← 返回首页</a>}>
      {content}
    </WorkflowChrome>} />;
}
