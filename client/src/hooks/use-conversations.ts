import { useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import { useI18n } from '@/i18n'
import { chatCommand } from '@/lib/chat-commands'
import {
  ACTIVE_CONVERSATION_EVENT, deleteConversation, listConversations, readActiveConversationId, updateConversation, writeActiveConversationId,
} from '@/lib/playground-conversations'
import { toast } from '@/lib/toast'

const watch = (cb: () => void) => { window.addEventListener(ACTIVE_CONVERSATION_EVENT, cb); return () => window.removeEventListener(ACTIVE_CONVERSATION_EVENT, cb) }

/** The saved chats, for the sidebar and the All chats page. The Chat page owns the open one and is told what happened to it. */
export function useConversations() {
  const { t } = useI18n()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const onChat = useLocation().pathname === '/'
  const activeId = useSyncExternalStore(watch, readActiveConversationId, () => null)
  const { data: conversations = [] } = useQuery({ queryKey: ['playground-conversations'], queryFn: listConversations })
  const refresh = () => qc.invalidateQueries({ queryKey: ['playground-conversations'] })
  const failed = (message: string) => (err: unknown) => { console.error('[chat]', message, err); toast.error(message); void refresh() }

  return {
    conversations,
    activeId: onChat ? activeId : null,
    open: (id: number | null) => {
      // An agent's work is saved here as text. Its own page has the photos, the files and the reply box.
      const agent = id === null ? undefined : Object.keys(localStorage).find(k => k.startsWith('agent.history.') && localStorage.getItem(k) === String(id))?.slice('agent.history.'.length)
      if (agent) { localStorage.setItem('agent.thread', agent); chatCommand({ do: 'agent', id: agent }); navigate('/agent'); return }
      if (onChat) chatCommand(id === null ? { do: 'new' } : { do: 'open', id })
      else { writeActiveConversationId(id); navigate('/') }
    },
    // Title only: re-sending the transcript could undo an answer that is still arriving.
    rename: (id: number, title: string) => {
      void updateConversation(id, { title }).then(saved => { chatCommand({ do: 'renamed', id, title: saved.title }); return refresh() }).catch(failed(t('playgroundSessions.renameFailed')))
    },
    remove: (id: number) => {
      void deleteConversation(id).then(() => {
        if (readActiveConversationId() === id) writeActiveConversationId(null)
        chatCommand({ do: 'deleted', id })
        return refresh()
      }).catch(failed(t('playgroundSessions.deleteFailed')))
    },
  }
}
