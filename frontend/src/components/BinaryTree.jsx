import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { fmtDay, fmtUsd } from '../coin.js';
import { isAdmin } from '../roles.js';

// Binary (Left / Right) team of the logged-in user. Members of the user's own
// downline can be opened to browse further down; nobody else's tree is reachable.
// Stakes are shown in USD, at their value when staked.
export default function BinaryTree({ user }) {
  const [rootId, setRootId] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const wrapRef = useRef(null);

  const load = useCallback((id) => {
    setError('');
    api(`/me/binary${id ? `?root=${encodeURIComponent(id)}` : ''}`)
      .then((d) => {
        setData(d);
        setRootId(id);
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => load(''), [load]);

  // On narrow screens the tree is wider than the card: open it centred on the
  // top member instead of at the far left.
  useEffect(() => {
    const el = wrapRef.current;
    if (el && el.scrollWidth > el.clientWidth) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [data]);

  const atMe = !data || data.root.id === data.viewer_id;

  return (
    <section className="card team">
      <div className="row spread wrap">
        <h2>My team</h2>
        {isAdmin(user) && <Link className="btn primary small" to="/team/add">+ Add user</Link>}
      </div>
      {error && <div className="alert error">{error}</div>}
      <p className="muted small">
        Sponsor:{' '}
        {data?.sponsor ? <strong className="text">@{data.sponsor.username || '—'} · {data.sponsor.full_name}</strong> : 'none'}
      </p>

      {data && (
        <>
          <div className="grid cards">
            <LegCard title="Left team" leg={data.left} />
            <LegCard title="Right team" leg={data.right} />
          </div>

          <div className="row spread wrap">
            <h3>{atMe ? 'Binary tree' : `Tree of @${data.root.username || data.root.full_name}`}</h3>
            {!atMe && (
              <div className="row">
                {data.up_id && (
                  <button className="btn small" onClick={() => load(data.up_id === data.viewer_id ? '' : data.up_id)}>
                    ↑ Up one level
                  </button>
                )}
                <button className="btn small" onClick={() => load('')}>Back to me</button>
              </div>
            )}
          </div>
          <div className="btree-wrap" ref={wrapRef}>
            <BNode node={data.root} isRoot depth={0} maxDepth={data.depth} onOpen={load} me={data.viewer_id} />
          </div>
          <p className="muted small">
            Showing {data.depth} levels. Click a member to see their part of the tree.
            {rootId || !isAdmin(user) ? '' : ' New users you add go to the bottom of the leg you choose.'}
          </p>
        </>
      )}
    </section>
  );
}

function LegCard({ title, leg }) {
  return (
    <div className="card stat">
      <div className="muted">{title}</div>
      <div className="big">{leg.members}</div>
      <div className="muted small">
        member{leg.members === 1 ? '' : 's'} · <strong className="text">{fmtUsd(leg.active_stake_usd)}</strong> active stake
      </div>
    </div>
  );
}

function BNode({ node, isRoot = false, depth, maxDepth, onOpen, me }) {
  const showChildren = depth < maxDepth;
  return (
    <div className="bt">
      <button
        type="button"
        className={`bt-node ${isRoot ? 'root' : ''} ${node.id === me ? 'me' : ''}`}
        onClick={() => !isRoot && onOpen(node.id === me ? '' : node.id)}
        disabled={isRoot}
        title={isRoot ? '' : 'Open this member’s tree'}
      >
        <span className="bt-name">@{node.username || '—'}</span>
        <span className="bt-sub mono bt-extra">{node.crypto_id}</span>
        <span className="bt-sub">{node.full_name}</span>
        <span className="bt-sub">{fmtUsd(node.active_stake_usd)} staked</span>
        <span className="bt-sub bt-extra">Joined {fmtDay(node.joined_at)}</span>
      </button>
      {showChildren ? (
        (node.left || node.right || depth + 1 < maxDepth) && (
          <div className="bt-children">
            <Slot child={node.left} label="Left" depth={depth} maxDepth={maxDepth} onOpen={onOpen} me={me} />
            <Slot child={node.right} label="Right" depth={depth} maxDepth={maxDepth} onOpen={onOpen} me={me} />
          </div>
        )
      ) : (
        (node.has_left || node.has_right) && (
          <button type="button" className="btn small bt-more" onClick={() => onOpen(node.id)}>More below ↓</button>
        )
      )}
    </div>
  );
}

function Slot({ child, label, depth, maxDepth, onOpen, me }) {
  return (
    <div className="bt-slot">
      <span className="bt-side">{label}</span>
      {child ? (
        <BNode node={child} depth={depth + 1} maxDepth={maxDepth} onOpen={onOpen} me={me} />
      ) : (
        <div className="bt-node empty">Empty</div>
      )}
    </div>
  );
}
