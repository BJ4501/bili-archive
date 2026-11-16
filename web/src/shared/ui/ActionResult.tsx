export default function ActionResult({ message, failure }: { message?: string | null; failure?: string | null }) {
  if (failure)
    return (
      <p className="action-result error" role="alert">
        {failure}
      </p>
    );

  return message ? (
    <p className="action-result" role="status">
      {message}
    </p>
  ) : null;
}
