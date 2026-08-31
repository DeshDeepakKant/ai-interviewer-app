/** Text written by the AI, which puts names from the code in `backticks`. */
export function TextWithCode({ text }: { text: string }) {
  return text.split(/`([^`\n]+)`/).map((part, index) =>
    // Splitting on a group puts what it matched at every second place
    index % 2 === 1 ? (
      <code key={index} translate="no" className="font-mono text-[0.92em]">
        {part}
      </code>
    ) : (
      part
    ),
  )
}
