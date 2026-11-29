export function Toast({ message }: { message: string }) {
  return <div className={message ? "toast toast-visible" : "toast"} aria-live="polite" aria-atomic="true">
    {message}
  </div>;
}
