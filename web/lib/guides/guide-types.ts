export interface GuideSource {
  label: string;
  url: string;
}

export interface GuideSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
}

export interface GuideStep {
  name: string;
  text: string;
}

export interface Guide {
  slug: string;
  /** Page title, at most 45 characters (the site adds its own suffix). */
  title: string;
  /** Search description, at most 155 characters. */
  description: string;
  /** ISO date the facts were last checked against the cited sources. */
  reviewed: string;
  intro: string;
  /** Present for how-to pages: becomes schema.org HowTo and a numbered list. */
  steps?: GuideStep[];
  sections: GuideSection[];
  /** Official documents (SEBI, NSE, BSE) the facts come from. */
  sources: GuideSource[];
  related: { label: string; href: string }[];
}
