import { useNavigate } from 'react-router-dom'
import { HistoryTab } from '@/components/playground/history-tab'
import { useConversations } from '@/hooks/use-conversations'
import { readActiveConversationId } from '@/lib/playground-conversations'

/** Every saved chat: search in the text, rename, export, delete. */
export default function ChatsPage() {
  const { open, rename, remove } = useConversations()
  const navigate = useNavigate()
  return <HistoryTab activeId={readActiveConversationId()} onResume={id => { open(id); navigate('/') }} onRename={rename} onDelete={remove} />
}
