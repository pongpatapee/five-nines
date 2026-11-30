import { BADGE_IDS, type BadgeId, type EarnedBadges } from '../../progression/index.ts';
import { NOTEBOOK_SCRIPT } from './cast.ts';
import { BadgeSeal } from './ink.tsx';

/** Each badge's mark inside its seal. */
export const BADGE_GLYPHS: Readonly<Record<BadgeId, string>> = {
  rightSized: 'fit',
  nPlusOne: 'N+1',
  pennyPincher: '$',
  fiveNinesClub: '5×9',
  napkinWizard: '≈',
};

/** The seal size the contents page draws, in the badge list behind the ID card. */
export const SEAL_SIZES = { list: 48 } as const;

/** Badges earned, of all there are. */
export function badgeCount(earned: EarnedBadges): number {
  return BADGE_IDS.filter((id) => earned[id] !== undefined).length;
}

/** The badges as stamps: inked when earned (with where), pencilled outlines with how to earn the rest. */
export function BadgeList({ earned, levelLabel }: { earned: EarnedBadges; levelLabel(levelId: string): string }) {
  return (
    <ul className="badge-shelf__list">
      {BADGE_IDS.map((id) => {
        const copy = NOTEBOOK_SCRIPT.badges[id];
        const record = earned[id];
        return (
          <li key={id} className="badge-shelf__badge" data-earned={record !== undefined}>
            <BadgeSeal glyph={BADGE_GLYPHS[id]} earned={record !== undefined} size={SEAL_SIZES.list} />
            <div className="badge-shelf__text">
              <b className="badge-shelf__name">
                {copy.name}
                <span className="visually-hidden">{record ? ', earned' : ', not earned yet'}</span>
              </b>
              <span className="badge-shelf__how">
                {record ? (record.levelId ? `Earned on ${levelLabel(record.levelId)}.` : 'Earned.') : copy.how}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
