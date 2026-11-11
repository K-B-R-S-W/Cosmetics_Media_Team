export function mapStageNameToIndex(stage) {
  switch (stage) {
    case "queued":
    case "waiting":
    case "reclaim_cleanup":
      return 0;
    case "claimed": return 0;
    case "preprocessing": return 1;
    case "speech_music":
    case "transcription": return 2;
    case "visual":
    case "vision_events":
    case "classification":
    case "content_class": return 3;
    case "brand_compliance":
    case "qc_checks":
    case "qc_judge":
    case "qc_judging": return 4;
    case "competitive":
    case "intelligence": return 5;
    case "prediction": return 6;
    case "reporting":
    case "completed": return 7;
    default: return 0;
  }
}
