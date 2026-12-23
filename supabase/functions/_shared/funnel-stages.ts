export interface FunnelStage {
  id: string; name: string; position: number; is_won: boolean; is_lost: boolean; ai_criteria: string | null;
}

// Etapas para onde a IA pode levar o card: a atual, as seguintes e a de perda. O
// funil só anda para a frente: depois do preço, uma dúvida sobre a matéria fazia
// o modelo devolver a pessoa para "Em conversa". Voltar etapa é com a equipe.
export function stagesAhead(stages: FunnelStage[], currentId: string | null): FunnelStage[] {
  const from = stages.find((s) => s.id === currentId)?.position ?? -1;
  return stages.filter((s) => s.ai_criteria?.trim() && (s.is_lost || s.position >= from));
}
