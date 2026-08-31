/** Answers with a button of their own. The backend recognises the words, so keep them as they are. */
export const EXPLAIN = 'Could you explain the question in simpler words?'
export const SKIP = "I don't know. Next question, please."

export const isQuickAnswer = (text: string) => text === EXPLAIN || text === SKIP
