import { Link } from 'react-router';

export default function NotFoundPage() {
  return (
    <section>
      <h1>页面不存在</h1>
      <Link to="/">返回库</Link>
    </section>
  );
}
