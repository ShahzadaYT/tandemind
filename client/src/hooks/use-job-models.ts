import { useChatModels } from '@/hooks/use-chat-models'

export type JobModel = { value: string; label: string; cloud: boolean; dead: boolean }

/** Instead of a model name: whichever cloud model answers. The server knows it by this word. */
export const ANY_CLOUD = 'cloud'
export const modelName = (models: JobModel[], id: string) => id === ANY_CLOUD ? 'cloud' : models.find(m => m.value === id)?.label ?? id

/** What a job can be pinned to. With Private on for the whole app, only this PC. */
export function useJobModels(): JobModel[] {
  const { options, locked } = useChatModels('agent')
  return options
    .filter(o => o.value !== 'auto' && o.value !== 'fusion' && !o.value.startsWith('auto:'))
    .map(o => ({
      value: o.value, label: o.label,
      cloud: !o.value.startsWith('local/') && o.sub !== 'custom',
      dead: 'probeStatus' in o && o.probeStatus === 'unavailable',
    }))
    .filter(m => !locked || !m.cloud)
    .sort((a, b) => Number(a.dead) - Number(b.dead))
}
