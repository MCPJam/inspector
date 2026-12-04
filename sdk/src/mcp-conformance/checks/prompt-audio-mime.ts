type AudioMimeFinding = {
  messageIndex: number;
  mime: "valid" | "missing" | "invalid";
};

type PromptRead = {
  promptName: string;
  read: "succeeded" | "rejected";
  audio: readonly AudioMimeFinding[];
};

type InvalidAudio = {
  promptName: string;
  messageIndex: number;
  mime: "missing" | "invalid";
};

type PromptAudioMimeGrade =
  | { status: "passed"; audioBlockCount: number }
  | { status: "failed"; invalidAudio: InvalidAudio[] }
  | { status: "not-applicable" }
  | { status: "could-not-run" };

/** Grade only field outcomes attributed to the corresponding prompt read. */
export function gradePromptAudioMime(
  reads: readonly PromptRead[],
): PromptAudioMimeGrade {
  const invalidAudio: InvalidAudio[] = [];
  let audioBlockCount = 0;
  let allRead = reads.length > 0;

  for (const { promptName, read, audio } of reads) {
    if (read === "rejected") allRead = false;
    for (const { messageIndex, mime } of audio) {
      if (mime === "valid") {
        audioBlockCount += 1;
      } else {
        invalidAudio.push({ promptName, messageIndex, mime });
      }
    }
  }

  // An observed violation still counts when strict validation rejected its
  // response. A pass or no-audio skip requires successful reads.
  if (invalidAudio.length > 0) return { status: "failed", invalidAudio };
  if (!allRead) return { status: "could-not-run" };
  return audioBlockCount > 0
    ? { status: "passed", audioBlockCount }
    : { status: "not-applicable" };
}
