import { useState, type ReactNode } from 'react'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  SAMPLING_FIELDS, SAMPLING_RANGES, formatSamplingValue, setSamplingEnabled, setSamplingValue, type SamplingField, type SamplingSettings,
} from '@/lib/playground-sampling'
import { clampBudget, type ReasoningChoice, type ReasoningControl, type ReasoningEffort } from '@/lib/playground-reasoning'
import { MAX_STEPS_CAP, clampMaxSteps, type AgentRunSettings, type CloudHelp } from '@/lib/agent'
import { useI18n } from '@/i18n'

// The Settings tab of the inspector: everything that shapes the next request. It owns
// no state; every change goes up to the page, which remembers it.

const FIELD_LABEL_KEYS: Record<SamplingField, string> = {
  temperature: 'playground.temperature',
  topP: 'playground.topP',
  maxTokens: 'playground.maxTokens',
}

const EFFORT_LABEL_KEYS: Record<ReasoningEffort, string> = {
  none: 'playground.reasoningOff',
  low: 'playground.reasoningLow',
  medium: 'playground.reasoningMedium',
  high: 'playground.reasoningHigh',
}

function SamplingControlRow({
  field,
  settings,
  onChange,
}: {
  field: SamplingField
  settings: SamplingSettings
  onChange: (next: SamplingSettings) => void
}) {
  const { t } = useI18n()
  const range = SAMPLING_RANGES[field]
  const control = settings[field]
  const label = t(FIELD_LABEL_KEYS[field])

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <label
          htmlFor={`playground-sampling-${field}`}
          className={`flex-1 truncate text-xs font-medium transition-colors ${
            control.enabled ? '' : 'text-muted-foreground'
          }`}
        >
          {label}
        </label>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {control.enabled
            ? formatSamplingValue(field, control.value)
            : t('playground.samplingDefault')}
        </span>
        <Switch
          size="sm"
          aria-label={label}
          checked={control.enabled}
          onCheckedChange={enabled => onChange(setSamplingEnabled(settings, field, enabled))}
        />
      </div>
      {/* max_tokens is an unbounded integer in practice, so it gets a box; the
          two [0,1]-ish knobs get sliders you can sweep. A switched-off control
          stays on screen, disabled, so the rail does not jump as you toggle. */}
      {field === 'maxTokens' ? (
        <input
          id={`playground-sampling-${field}`}
          type="number"
          inputMode="numeric"
          min={range.min}
          max={range.max}
          step={range.step}
          disabled={!control.enabled}
          value={control.value}
          onChange={e => onChange(setSamplingValue(settings, field, Number(e.target.value)))}
          aria-label={label}
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 font-mono text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"
        />
      ) : (
        <input
          id={`playground-sampling-${field}`}
          type="range"
          min={range.min}
          max={range.max}
          step={range.step}
          disabled={!control.enabled}
          value={control.value}
          onChange={e => onChange(setSamplingValue(settings, field, Number(e.target.value)))}
          aria-label={label}
          className="w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
        />
      )}
    </div>
  )
}

// Effort and thinking budget for the picked model (#2028). Built from the same
// pieces as the sampling section above: heading and hint, a labelled control,
// and a label / value / switch row over a number box for the budget. A model
// with no known support keeps the heading and says so in the hint, so the
// section does not jump in and out of the rail as you switch models.
function ReasoningSection({
  reasoning,
  onChange,
}: {
  reasoning: { control: ReasoningControl; choice: ReasoningChoice } | null
  onChange: (next: ReasoningChoice) => void
}) {
  const { t } = useI18n()
  const budgetLabel = t('playground.thinkingBudget')
  const range = reasoning?.control.thinkingBudget
  const choice = reasoning?.choice
  const thinkingOff = choice?.effort === 'none'
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null)

  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <span className="block text-xs font-medium">{t('playground.reasoningHeading')}</span>
        <p className="text-xs leading-snug text-muted-foreground">
          {reasoning ? t('playground.reasoningHelp') : t('playground.reasoningUnsupported')}
        </p>
      </div>
      {reasoning && choice && (
        <>
          <div className="space-y-1.5">
            <span id="playground-reasoning-effort-label" className="block text-xs font-medium">
              {t('playground.reasoningEffort')}
            </span>
            <Select
              value={choice.effort}
              onValueChange={value => {
                if (value) onChange({ ...choice, effort: value as ReasoningEffort })
              }}
            >
              <SelectTrigger
                aria-labelledby="playground-reasoning-effort-label"
                className="h-8 w-full px-3 hover:bg-muted/50"
              >
                <SelectValue>{(value: string) => t(EFFORT_LABEL_KEYS[value as ReasoningEffort])}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end" alignItemWithTrigger={false}>
                {reasoning.control.efforts.map(effort => (
                  <SelectItem key={effort} value={effort} label={t(EFFORT_LABEL_KEYS[effort])}>
                    {t(EFFORT_LABEL_KEYS[effort])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {range && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="playground-thinking-budget"
                  className={`flex-1 truncate text-xs font-medium transition-colors ${
                    choice.budgetOn ? '' : 'text-muted-foreground'
                  }`}
                >
                  {budgetLabel}
                </label>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {choice.budgetOn ? choice.budget : t('playground.samplingDefault')}
                </span>
                <Switch
                  size="sm"
                  aria-label={budgetLabel}
                  checked={choice.budgetOn}
                  disabled={thinkingOff}
                  onCheckedChange={budgetOn => onChange({ ...choice, budgetOn })}
                />
              </div>
              <input
                id="playground-thinking-budget"
                type="number"
                inputMode="numeric"
                min={range.min}
                max={range.max}
                step={1}
                disabled={!choice.budgetOn}
                // A half-typed number ("4" on the way to 4096) may sit below the
                // model's minimum, so the box keeps its own text while typing
                // and only in-range values are saved; leaving it clamps.
                value={budgetDraft ?? String(choice.budget)}
                onChange={e => {
                  const text = e.target.value
                  setBudgetDraft(text)
                  const n = Number(text)
                  if (text !== '' && Number.isInteger(n) && n >= range.min && n <= range.max) {
                    onChange({ ...choice, budget: n })
                  }
                }}
                onBlur={() => {
                  if (budgetDraft !== null && budgetDraft.trim() !== '') {
                    onChange({ ...choice, budget: clampBudget(Number(budgetDraft), range) })
                  }
                  setBudgetDraft(null)
                }}
                aria-label={budgetLabel}
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 font-mono text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function AgentSettings({ value, onChange }: { value: AgentRunSettings; onChange: (next: AgentRunSettings) => void }) {
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="agent-settings-max-steps" className="text-xs font-medium">
            Check itself after
          </label>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {value.maxSteps} steps
          </span>
        </div>
        <p className="text-xs leading-snug text-muted-foreground">
          Going well, it goes on by itself, up to 200 steps. Going nowhere, it stops and tells you where it stands.
        </p>
        <div className="grid grid-cols-4 gap-1" role="group" aria-label="Step presets">
          {[25, 50, 100, 200].map(preset => {
            const active = value.maxSteps === preset
            return (
              <button
                key={preset}
                type="button"
                onClick={() => onChange({ ...value, maxSteps: preset })}
                className={`h-7 rounded-md border text-xs font-mono tabular-nums transition-colors ${
                  active
                    ? 'border-foreground bg-foreground text-background font-medium'
                    : 'border-input bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                }`}
              >
                {preset}
              </button>
            )
          })}
        </div>
        <input
          id="agent-settings-max-steps"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_STEPS_CAP}
          step={1}
          value={value.maxSteps}
          onChange={e => onChange({
            ...value,
            maxSteps: clampMaxSteps(Number(e.target.value)),
          })}
          aria-label="Steps before it checks itself"
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 font-mono text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        />
      </div>

      <div className="space-y-1.5">
        <span id="agent-cloud-help-label" className="block text-xs font-medium">
          When stuck
        </span>
        <p className="text-xs leading-snug text-muted-foreground">
          What to do if the model hits a limit or gets stuck.
        </p>
        <Select
          value={value.cloudHelp}
          onValueChange={v => {
            if (v) onChange({ ...value, cloudHelp: v as CloudHelp })
          }}
        >
          <SelectTrigger
            aria-labelledby="agent-cloud-help-label"
            className="h-8 w-full px-3 hover:bg-muted/50"
          >
            <SelectValue>
              {(v: string) =>
                v === 'auto'
                  ? 'Switch to cloud automatically'
                  : v === 'off'
                    ? 'Stay on current model'
                    : 'Ask before switching to cloud'
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false}>
            <SelectItem value="ask" label="Ask before switching to cloud">Ask before switching to cloud</SelectItem>
            <SelectItem value="auto" label="Switch to cloud automatically">Switch to cloud automatically</SelectItem>
            <SelectItem value="off" label="Stay on current model">Stay on current model</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <div className="space-y-0.5">
          <span className="block text-xs font-medium">Web search</span>
          <p className="text-xs leading-snug text-muted-foreground">
            Let the agent search the web and fetch URLs during a run.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="agent-allow-web" className="flex-1 text-xs">
            Allow web search &amp; URL fetch
          </label>
          <Switch
            id="agent-allow-web"
            size="sm"
            checked={value.allowWeb}
            onCheckedChange={allowWeb => onChange({ ...value, allowWeb })}
          />
        </div>
      </div>
    </div>
  )
}

export function ChatSettings({ systemPrompt, onSystemPromptChange, sampling, onSamplingChange, reasoning, onReasoningChange, children }: {
  systemPrompt: string
  onSystemPromptChange: (value: string) => void
  sampling: SamplingSettings
  onSamplingChange: (next: SamplingSettings) => void
  /** Reasoning knobs the picked model is known to honor (#2028); null when nothing is known and nothing is sent. */
  reasoning: { control: ReasoningControl; choice: ReasoningChoice } | null
  onReasoningChange: (next: ReasoningChoice) => void
  children?: ReactNode
}) {
  const { t } = useI18n()
  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <label htmlFor="playground-system-prompt" className="flex items-center gap-1.5 text-xs font-medium">
          {t('playground.systemPromptLabel')}
          {systemPrompt.trim() && <span className="size-1.5 rounded-full bg-primary/70" />}
        </label>
        <textarea
          id="playground-system-prompt"
          value={systemPrompt}
          onChange={e => onSystemPromptChange(e.target.value)}
          placeholder={t('playground.systemPromptPlaceholder')}
          rows={4}
          className="max-h-64 min-h-[88px] w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
        />
      </div>

      <div className="space-y-3">
        <div className="space-y-0.5">
          <span className="block text-xs font-medium">{t('playground.samplingHeading')}</span>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('playground.samplingHelp')}
          </p>
        </div>
        {SAMPLING_FIELDS.map(field => (
          <SamplingControlRow
            key={field}
            field={field}
            settings={sampling}
            onChange={onSamplingChange}
          />
        ))}
      </div>

      <ReasoningSection reasoning={reasoning} onChange={onReasoningChange} />
      {children}
    </div>
  )
}
