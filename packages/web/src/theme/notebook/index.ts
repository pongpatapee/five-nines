/**
 * The engineer's notebook: graph paper, ink doodles, red pen and a cast of stationery (docs/design.md, "Art
 * direction"). Everything style-specific lives in this folder: art, copy, and the stylesheets, whose raw colours are
 * all in `styles/tokens.css`.
 */
import type { Theme } from '../contract.ts';
import { BudgetMeter } from './BudgetMeter.tsx';
import { CampaignMap } from './CampaignMap.tsx';
import { NOTEBOOK_SCRIPT } from './cast.ts';
import { CastLine } from './Characters.tsx';
import { Briefing } from './Briefing.tsx';
import { BUILD_SCRIPT, ComponentIntro } from './ComponentIntro.tsx';
import { ComponentDoodle } from './doodles.tsx';
import { FIELD_GUIDE_SCRIPT, FieldGuide } from './FieldGuide.tsx';
import { GradeCard, HintLadderView } from './GradeCard.tsx';
import { CalculatorMark, Cross, HandArrow, HandBox, NinesDots, RootCauseCircle, SpeakerMark, Tick } from './ink.tsx';
import { StickyGradeLogo } from './Logo.tsx';
import { COMPONENT_NAMES, REGION_NAMES } from './names.ts';
import { NapkinWorking } from './NapkinWorking.tsx';
import { NumbersBox, numbersText } from './numbers.tsx';
import { PostmortemCard } from './PostmortemCard.tsx';
import { ProfileCard } from './ProfileCard.tsx';
import { Shell } from './Shell.tsx';
import { NOTEBOOK_STORY } from './story.ts';
import { AllHands, BriefingCard } from './Story.tsx';
import { TitlePage } from './TitlePage.tsx';
import { NOTEBOOK_SOUNDS } from './sounds.ts';
import { UtilizationGauge } from './UtilizationGauge.tsx';
// In cascade order: later sheets override earlier ones at equal specificity.
import './styles/tokens.css';
import './styles/global.css';
import './styles/canvas.css';
import './styles/notebook.css';
import './styles/editor.css';
import './styles/playback.css';
import './styles/results.css';
import './styles/screens.css';
import './styles/rewards.css';
import './styles/story.css';
import './styles/title.css';
import './styles/intro.css';
import './styles/briefing.css';
import './styles/calculator.css';

export const notebookTheme: Theme = {
  Shell,
  cast: NOTEBOOK_SCRIPT,
  story: NOTEBOOK_STORY,
  TitlePage,
  AllHands,
  BriefingCard,
  Briefing,
  CastLine,
  words: {
    level: 'page',
    levelShort: (levelNumber) => `p.${levelNumber}`,
    home: 'contents',
    homeLong: 'table of contents',
    cover: 'cover',
    tagline: "an engineer's field notebook",
    regionDark: 'dark',
  },
  componentNames: COMPONENT_NAMES,
  regionNames: REGION_NAMES,
  ComponentArt: ComponentDoodle,
  BudgetMeter,
  PostmortemCard,
  NapkinWorking,
  numbersText,
  NumbersBox,
  FieldGuide,
  fieldGuide: FIELD_GUIDE_SCRIPT,
  ComponentIntro,
  build: BUILD_SCRIPT,
  GradeCard,
  HintLadderView,
  CampaignMap,
  UtilizationGauge,
  ProfileCard,
  marks: {
    Arrow: HandArrow,
    Checkbox: HandBox,
    Met: Tick,
    NotMet: Cross,
    Nines: NinesDots,
    RootCause: RootCauseCircle,
    Sound: SpeakerMark,
    Calculator: CalculatorMark,
    Logo: StickyGradeLogo,
  },
  sounds: NOTEBOOK_SOUNDS,
};
