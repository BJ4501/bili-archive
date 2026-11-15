export default function ActionResult({ message, failure }: { message?: string | null; failure?: string | null }) {
  if (failure)
    return (
      <p className="notice error my-[7px] text-danger" role="alert">
        {failure}
      </p>
    );

  return message ? (
    <p className="notice my-[7px] text-muted" role="status">
      {message}
    </p>
  ) : null;
}
