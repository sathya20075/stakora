import { useAuth } from '../auth/AuthContext.jsx';
import BinaryTree from '../components/BinaryTree.jsx';
import TeamBonus from '../components/TeamBonus.jsx';

// The user's binary team and their referral and matching bonuses.
export default function Team() {
  const { user } = useAuth();
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Team</h1>
          <p className="muted">Your Left and Right team, and the bonuses it earns you.</p>
        </div>
      </div>
      <h2>Referral &amp; matching bonuses</h2>
      <TeamBonus path="/me/team-bonus" compact />
      <BinaryTree user={user} />
    </div>
  );
}
