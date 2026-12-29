/**
 * Text for `/methodology/district-points`, how District Locks predicts points.
 * The tab's own labels are in `districtLedgerCopy.ts`.
 *
 * Voice, for exported strings: no dash characters (ranges in words), flat third
 * person, short sentences, numbers in small tables, never a plus minus sign.
 *
 * Every number must trace to one of these; write no other figure:
 * - `pnpm measure:alliance-win-probability`
 * - `pnpm measure:selection-agreement`
 * - `pnpm measure:award-slate`
 * - `pointFormulas.reconciliation.test.ts`
 * - `selectionModel.reconciliation.test.ts`
 * - `SIMULATION_DRAWS` in `simulationProtocol.ts`
 * - `pnpm measure:champ-cutoff` (Champ Locks only, so its sentence names that
 *   tab; the range covers less than the 72% to 88% target and is quoted as is)
 * - `pnpm measure:district-cutoff` (District Locks at rewound stops, the cutoff
 *   line only; coverage sits above the target and is quoted as measured)
 *
 * The rewound view and championship field paragraphs carry no figure, because
 * nothing measures them.
 */

export const DISTRICT_LEDGER_PAGE_TITLE = "Predicting district points";

export const DISTRICT_LEDGER_LEAD =
  "SigmaScout predicts how many district points each team will finish its district season with. This page states how every category is predicted, how closely each part of the model matches what really happened, and what the model leaves out.";

/** The sections in render order. A test matches `DISTRICT_LEDGER_SECTIONS` against this. */
export const DISTRICT_LEDGER_SECTION_IDS = [
  "how-district-points-work",
  "how-open-categories-are-predicted",
  "the-alliance-selection-model",
  "award-base-rates",
  "how-well-the-bracket-pricer-works",
  "what-this-does-not-model",
] as const;
export type DistrictLedgerSectionId = (typeof DISTRICT_LEDGER_SECTION_IDS)[number];

export interface DistrictLedgerTable {
  readonly caption?: string;
  readonly head: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export interface DistrictLedgerSection {
  readonly id: DistrictLedgerSectionId;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly table?: DistrictLedgerTable;
}

export const DISTRICT_LEDGER_SECTIONS: readonly DistrictLedgerSection[] = [
  {
    id: "how-district-points-work",
    heading: "How district points work",
    paragraphs: [
      "A team earns district points at every district event it plays. Four categories make up an event total, and a team's event totals make up its season total.",
      "Every formula below reproduces the value The Blue Alliance itself reports, checked row by row across ten seasons.",
      "A team is also Locked when the points still available in the district cannot lift enough rivals past it. Points are shared out inside an event, so the whole district has far fewer points left than the sum of what every rival could reach on its own. Either test is enough on its own, and both are applied at every position.",
      "Once the District Championship alliances are picked, Locked on the Champ Locks tab also counts, for each team, the most rivals that can pass it or take a slot from it in any way the bracket and the awards can still fall, counting each rival once, and locks the team when that count is below the open slots. A championship played in divisions counts every division's bracket and the finals between the division winners. A district with two championships counts both of them.",
      "A team knocked out of the playoffs has its playoff points settled as soon as its alliance's place in the bracket is decided. From then on Locked allows it no more playoff points than that place pays, and counts them as earned once The Blue Alliance posts them. Until The Blue Alliance posts the number, the grey value reads up to the points that place pays.",
      "A team still playing in the playoffs is credited the playoff points its wins have already secured, before The Blue Alliance posts them. The Blue Alliance shares an alliance's playoff points among its robots by the wins each was on the field for, so a robot that sat out a win has secured less. An open Playoffs cell reads at least that many points, and the earned figure beside the team counts them.",
      "On the District Locks tab, Locked and Locked out at a rewound point count only the district event points a team had earned by then, never District Championship points.",
      "Once the District Championship has started and its points are posted for its whole field, the live District Locks view shows who is in its field. A team in the field reads Locked, a team that earned a place and is not in the field reads Declined, and every other team reads Locked out.",
      "The Champ Locks tab predicts each team's finish in the race for the district's FIRST Championship slots, adding the District Championship's own four categories to the district season total. Only the grand total folds in the chance of being there. A championship played in divisions adds the finals points to the District Championship row once they are earned.",
      "Until the District Championship starts, the championship is simulated with a field made of the teams that are Locked or In range, at a rewound point and on the live view alike. A team outside that field reads out of range in the championship row, and its grand total counts district points only.",
      "On the live view, until the championship field is set, a team already registered at the championship is priced from the championship's own prediction where one is published, and once the District Championship has started, teams not registered at it are left out of the table. Two cases fall back to an estimate from the points teams at the same place in past championship fields scored, using only seasons before the one shown: a district whose championship is not yet on the season's data, and a season the simulation cannot price yet. There the four championship categories read not yet priced, and a season with no earlier season to learn from shows the district season alone until the field is set.",
      "Until a championship's points are posted for its whole field, a team not yet listed there is still treated as able to attend.",
    ],
    table: {
      caption: "The four categories, and what a district championship is worth",
      head: ["Category", "Points", "Checked against the corpus"],
      rows: [
        [
          "Qualification",
          "The game manual's inverse error function formula on a team's qualification rank and the size of the field.",
          "29,796 rows, 0 mismatches",
        ],
        [
          "Alliance selection",
          "A captain or a first pick earns 17 minus the alliance number. A second pick earns the alliance number itself. A fourth robot earns nothing.",
          "20,209 rows, 0 mismatches",
        ],
        [
          "Playoffs",
          "Final placement only: 30 for first, 20 for second, 13 for third, 7 for fourth, and nothing for fifth through eighth.",
          "491 brackets and 10,547 rows, 0 mismatches",
        ],
        [
          "Awards",
          "Each team award a team wins at the event pays: 10 for Impact, 8 for Engineering Inspiration or Rookie All Star, and 5 for any other team award that pays points.",
          "29,871 rows, 0 mismatches",
        ],
        [
          "District championship",
          "Every value a team earns at a district championship is three times the district event value.",
          "The same formulas, at the championship weight",
        ],
      ],
    },
  },
  {
    id: "how-open-categories-are-predicted",
    heading: "How the open categories are predicted",
    paragraphs: [
      "One run produces a ranking, then the captains and the picks, then the bracket. A team's four numbers in a run therefore belong to the same imagined weekend, and each histogram is one marginal of the same runs.",
      "The event total is the per run sum of the four categories. The season total is the exact convolution of a team's event totals, plus the rookie bonus and any adjustments.",
      "The rookie bonus is 10 points in a team's first season and 5 in its second. It is added once per season to the season total and to the floor the locks use, never to an event total. The Team cell prints it when it applies.",
      "A category that is already settled shows the points the team earned, not a prediction. A category counts as settled once its points are posted. An event nobody has played yet is priced by the pipeline before the season, and the browser computes nothing for it.",
      "A team registered for an event but absent from its published match schedule earns no qualification, alliance selection or playoff points there, and its event total is its award prediction alone.",
      "An open cell shows either a median with a likely range, or a chance followed by the outcome it measures, with the points that outcome pays on the line beneath. The Playoffs cell names a finish instead, as the next paragraph describes. Likely means the 10th to the 90th percentile, and no chance is ever printed as 100 percent.",
      "The Playoffs cell names a best guess finish: 1st, 2nd, 3rd or 4th, or 5th to 8th. Third and fourth are one finish, and fifth to eighth are another. The best guess is the finish that came up in the most runs, and a tie goes to the better finish.",
      "The line beneath gives the share of runs that ended there and the points that finish pays. A finish the bracket has already ruled out is never the best guess. Where the cell adds up more than one event, as the Champ Locks District points row does, no one finish describes it, and the cell shows a median with a likely range instead.",
      "An alliance whose placement is already settled shows the points that placement pays. A team on no alliance once alliance selection is over reads not picked, and only a backup call can still earn it playoff points. Before then, a team left off every alliance in more than half of the runs reads not picked, with its chance of being on an alliance on the line beneath.",
      "Where the runs report which teams were left off every alliance, fifth to eighth means picked but out of the top four. At an event that has not started, fifth to eighth also counts the runs that left the team off every alliance.",
      "An elimination match already played is taken as played rather than priced again, so every run starts from the bracket as it stands. The best guess and its chance therefore move as the playoffs go on.",
      "Clicking a Playoffs, Awards or Alliance selection cell lists the outcomes that category can pay rather than drawing a histogram. Each row names one outcome and carries the share of runs that produced it, read from the same runs the cell's own figure comes from. Rows the bracket, the announced alliances or the final ranking have already ruled out are left off.",
      "The Playoffs list keeps third and fourth on separate rows, and its headline names the same best guess as the cell.",
      "The Alliance selection cell names the likelier of the two routes onto a playoff alliance, either captaining one or being picked onto one. The points alone cannot tell those two apart, because a captain and a first pick earn the same amount on the same alliance. Once the alliances are announced, the cell prints the exact points and the alliance that team joined, and once qualification is over the top ranked team already reads captain of alliance 1, which it always is.",
      "Every team still in the points race also carries its chance of qualifying on district points, which is the share of 1,000 runs where its season total lands inside the qualifying slots. Every team at one event reads its points from the same run of that event, so two teams there never take the same points, except at an event priced from a stored bake before it started. A chance never moves a status, and a team whose place is already settled prints none.",
      "The District Locks tab also prints a predicted cutoff. In each of the 1,000 runs the line is the season total of the last team inside the qualifying slots, taken over the same pool of teams still racing for points that the statuses use. The predicted cutoff is the median of that line across the runs, and the likely range beside it is the 10th to the 90th percentile of the same line.",
      "Teams whose median predicted total sits at or above the predicted cutoff are In range, and teams below it are Out of range. The dashed line on every grand total plot is drawn at the same number. Locked, Locked out and Prequalified are guarantees and never depend on the cutoff.",
      "Until the runs finish those two chips read Pending and no cutoff is printed. Where the runs fail or cannot be set up they read No call and no cutoff is printed.",
      "At the season start and after each competition week of 48 district seasons, 2023 to 2026, predicted only from the matches already played, the simulated line missed the cutoff the season settled on by 1.2 points on average over 205 positions, against 2.2 for the midpoint rule at the same positions. Its likely range held the settled cutoff at 184 of those 205 positions, 90%, where a range this wide should hold about 80%. The settled cutoff is the one this tab prints once every team has finished, not the line The Blue Alliance publishes, which ranks a different total.",
      "Once every team still racing for points has finished its season, nothing is drawn any more. The cutoff is then the midpoint of the last team inside the slots and the first team outside them, which is the midpoint rule. The midpoint rule also applies, with no likely range, where the runs left out a team whose season total could not be built, because they ranked a smaller field.",
      "The Champ Locks tab reads its predicted cutoff the same way, except that each team's district points are drawn on their own. In each run the District Championship winning alliance and its Impact, Engineering Inspiration and Rookie All Star winners are also drawn and take their slots first, and the line is read from the teams left. The draws pick award winners the same way the award cells are priced.",
      "Teams at or above that line are In range and teams below it are Out of range. Until the runs finish those two chips read Pending, and where no line can be drawn they read No call. Once the District Championship awards are posted nothing is drawn any more, and the midpoint rule applies.",
      "On the Champ Locks tab, at the end of each district season and predicted only from the seasons before it, the simulated line missed the published line by 17.6 points on average over 69 district seasons, against 39.0 for the midpoint rule. Its likely range, the 10th to the 90th percentile of that line across the runs, held the published line in 48 of 69 seasons, 70%, where a range this wide should hold about 80%.",
      "On the Champ Locks tab a run also counts a team as qualified when it lands on the winning alliance or draws one of those awards.",
      "A rewound view predicts every match still ahead from the ratings and odds as they stood at that stop. An event whose schedule was not yet posted then is predicted over generated schedules, as an event that has not started is. A playoff stop, Round 1 to Round 5 or Finals, keeps the real result of every set played by then and predicts the rest.",
    ],
    table: {
      caption: "What decides each open category",
      head: ["Category", "How it is predicted"],
      rows: [
        [
          "Qualification",
          "The rank simulation over the event's remaining matches, then the game manual's formula on the rank that run drew.",
        ],
        ["Alliance selection", "The captains and the two picks of that same drawn ranking, then the selection point values."],
        [
          "Playoffs",
          "The eight alliance double elimination bracket, with every match still to be played priced from the two alliances' published ratings.",
        ],
        [
          "Awards",
          "Each event has an expected number of each award, shared among the teams that can win it by how teams like it have won before. District events and District Championships work the same way.",
        ],
      ],
    },
  },
  {
    id: "the-alliance-selection-model",
    heading: "The alliance selection model",
    paragraphs: [
      "The captain at each alliance's turn is the highest ranked team not yet on an alliance. The draft runs alliance 1 through alliance 8 and then alliance 8 back down to alliance 1.",
      "Each pick is drawn from a table of where real picks sat in the line of teams still available, sorted by rating. That table and how it scores are on the Predicting alliance picks page.",
      "The one captain slot the rule missed is alliance 8 at 2026milac, where the rule expected the team ranked 13 and the real captain was ranked 14.",
      "The second pick is the weaker half. Its exact agreement is 22.96% against a floor of 7.85%, about 2.9 times the floor, where first picks run about 11 times their own floor. The real second pick typically sits at position 4 in the model's list, against position 2 for a first pick.",
    ],
    table: {
      caption: "Measured against the real draft",
      head: ["What was measured", "The model", "No information floor"],
      rows: [
        ["Captain slots named correctly, 485 events, 2023 to 2026", "99.97%, or 3,879 of 3,880", "3.75%"],
        ["The same slots, under the rule that the captains are the eight best ranked teams", "25.15%, or 976 of 3,880", "3.75%"],
        ["Pick order, exact agreement, 2,256 turns in 2026", "33.91%", "5.90%"],
        ["First picks, exact agreement, 1,128 turns", "44.86%", "3.95%"],
        ["Second picks, exact agreement, 1,128 turns", "22.96%", "7.85%"],
        ["Pick order, the real pick inside the model's top 3", "62.63%", "not measured"],
      ],
    },
  },
  {
    id: "award-base-rates",
    heading: "How awards are predicted",
    paragraphs: [
      "Each event gives a known number of each award. The awards are shared among the teams that can win them. District events and District Championships are priced the same way.",
      "The number of each award is how many an event gave on average in the most recent earlier season. Only the awards on FIRST's list for the season count, so an award FIRST retired adds nothing.",
      "In 2026 a district event was expected to give 0.97 Impact awards, 0.98 Engineering Inspiration awards and 11.71 other team awards. An event with a rookie was expected to give 0.91 Rookie All Star awards.",
      "Engineering Inspiration goes only to veterans, and Rookie All Star only to rookies. A team that won Impact, Engineering Inspiration or Rookie All Star at an earlier district event that season cannot win the same award at a later one. At a District Championship those three awards go only to teams that won the same award at a district event that season.",
      "A team's share rests on how often teams with the same award record won before, in earlier seasons only. For Impact, earlier Impact wins count first and other earlier team awards second. An award record counts every team award that pays district points, won at any event in an earlier season.",
      "The prediction gives a team at most one award at an event, its highest. The weights and their sample sizes are on the Predicting awards page.",
      "No award prediction moves a team's status. A Locked verdict stays a guarantee.",
      "A team with no published award profile is priced as a veteran with no earlier awards.",
      "One qualification slot is held back for every district event whose Impact award is still to come. The Impact winner at a district event takes a slot, so a team is never told it is Locked on a slot an award is about to claim. A slot held back this way returns to the points race as soon as that award is posted.",
    ],
  },
  {
    id: "how-well-the-bracket-pricer-works",
    heading: "How well the bracket pricer works",
    paragraphs: [
      "The browser prices an alliance from two numbers a published event file already carries for every team: its rating and its own uncertainty.",
      "This is an approximation of the number the site publishes, not the same calculation. Over 23,153 played matches in 2026 the two sit 0.0516 apart on average, and half the time within 0.0399.",
    ],
    table: {
      caption: "The browser's number against the site's own, over 23,153 played matches in 2026",
      head: ["Measure", "Value"],
      rows: [
        ["Mean absolute gap against the published win probability", "0.0516"],
        ["Median absolute gap", "0.0399"],
        ["Ninetieth percentile absolute gap", "0.1152"],
        ["Matches where the two pick different winners", "4.22%"],
        ["Brier, the number the browser computes", "0.1436"],
        ["Brier, the number the site publishes", "0.1417"],
        ["Brier, a coin", "0.2494"],
        ["Brier, the sign of the rating difference alone", "0.2078"],
      ],
    },
  },
  {
    id: "what-this-does-not-model",
    heading: "What this does not model",
    paragraphs: ["Each limit below is recorded in the code that produced the numbers above."],
    table: {
      caption: "Limits",
      head: ["Limit", "What is known about it"],
      rows: [
        ["Declines are not modelled", "One captain slot in 3,880 went to a lower ranked team, at 2026milac."],
        [
          "The award draw does not depend on how a team did on the field",
          "A team's share of an award reads only its earlier awards and whether it is a rookie.",
        ],
        [
          "An award in its first season is priced like the other awards worth the same points",
          "Its expected number is their average, and its winners follow their weights. From its second season it is measured on its own.",
        ],
        [
          "Under 24 teams, the simulation seats whole alliances from the top seed down and the rest forfeit",
          "The pattern measured at 5 of 5 such district events.",
        ],
        [
          "An event nobody has played is priced from each team's current rating over generated schedules",
          "The schedule The Blue Alliance will publish is not known when those numbers are baked.",
        ],
        [
          "A team with no result yet this season is rated as SPR rates a team it has not seen",
          "Its uncertainty is the league's prior for that rating, not anything the team has shown.",
        ],
        [
          "Every baked number's resolution is set by its draw count",
          "4,000 draws per event, with a measured movement between seeds of at most 0.03525.",
        ],
        [
          "An event whose awards are posted can still read as open",
          "When the award rows are missing and no team earned award points, the award cell stays open at its predicted odds.",
        ],
        [
          "Awards are picked up for a day after an event's last match",
          "An award posted later arrives when the district next has an event in play, or at the next offline republish.",
        ],
        [
          "A Locked waits until an event's Impact award is listed and its award list has been unchanged for an hour",
          "Until then the places that event's awards can take stay held back. At a district championship the wait also covers the Winner, Engineering Inspiration and Rookie All Star awards. An event missing its Impact award, or a district championship missing its Winner, Engineering Inspiration or Rookie All Star award, is read after twelve unchanged hours.",
        ],
      ],
    },
  },
];
