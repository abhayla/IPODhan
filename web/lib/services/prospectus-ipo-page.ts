/**
 * One page of a prospectus list: one row per IPO, with its DRHP and RHP.
 * The page is cut over IPOs and the documents are read afterwards. Cutting over the
 * ipos-to-documents join counted an IPO once per document.
 */

import { db } from '@/lib/db';
import { ipos, documents } from '@/lib/db';
import { eq, and, ilike, sql, inArray } from 'drizzle-orm';
import { REAL_IPO_OFFERING_TYPES } from '@ipodhan/shared/utils/offering-type';
import { publicDocuments, publicDocumentTitle } from '@/lib/db/public-documents';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';

export interface ProspectusFilters {
  companyName?: string;
  exchange?: 'All' | 'BSE' | 'NSE' | 'Both';
  page?: number;
  limit?: number;
}

export interface ProspectusDocumentLink {
  id: string;
  title: string;
  url: string;
  fileSize: number | null;
  uploadedAt: Date;
}

export interface ProspectusIpoRow {
  ipo: {
    id: string;
    companyName: string;
    slug: string;
    segment: 'MAINBOARD' | 'SME' | null;
    offeringType: string;
    listingExchanges: ('NSE' | 'BSE')[] | null;
  };
  drhpDocument: ProspectusDocumentLink | null;
  rhpDocument: ProspectusDocumentLink | null;
}

export interface ProspectusPage {
  data: ProspectusIpoRow[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export async function getProspectusPage(
  segment: 'MAINBOARD' | 'SME',
  filters?: ProspectusFilters
): Promise<ProspectusPage> {
  const page = filters?.page || 1;
  const limit = filters?.limit || 50;
  const skip = (page - 1) * limit;
  const companyName = filters?.companyName?.trim() || '';
  const exchange = filters?.exchange || 'All';

  // Segment alone is not enough: a rights issue or OFS can carry one, and it has no IPO page (T-310).
  const conditions = [
    eq(ipos.segment, segment),
    inArray(ipos.offeringType, [...REAL_IPO_OFFERING_TYPES]),
    publicIpoVisible(), // §9.2 item 23
  ];

  if (companyName) {
    conditions.push(ilike(ipos.companyName, `%${companyName}%`));
  }

  if (exchange === 'Both') {
    // Containment ignores order. One test only: an OR here would sit unbracketed inside and()
    // and skip the offering type, segment and hidden-row gates above.
    conditions.push(sql`${ipos.listingExchanges}::jsonb @> '["NSE","BSE"]'::jsonb`);
  } else if (exchange !== 'All') {
    conditions.push(sql`${ipos.listingExchanges}::jsonb @> ${JSON.stringify([exchange])}::jsonb`);
  }

  const [counted, pageIpos] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(ipos).where(and(...conditions)),
    db
      .select({
        id: ipos.id,
        companyName: ipos.companyName,
        slug: ipos.slug,
        segment: ipos.segment,
        offeringType: ipos.offeringType,
        listingExchanges: ipos.listingExchanges,
      })
      .from(ipos)
      .where(and(...conditions))
      // id breaks ties, so an IPO cannot move between pages from one request to the next.
      .orderBy(ipos.companyName, ipos.id)
      .limit(limit)
      .offset(skip),
  ]);

  const total = counted[0]?.total ?? 0;
  const rows = new Map<string, ProspectusIpoRow>(
    pageIpos.map((ipo) => [ipo.id, { ipo, drhpDocument: null, rhpDocument: null }])
  );

  if (rows.size > 0) {
    // Oldest first with superseded rows before active ones, so the last write per type wins.
    const found = await db
      .select({
        ipoId: documents.ipoId,
        id: documents.id,
        type: documents.type,
        title: documents.title,
        url: documents.url,
        fileSize: documents.fileSize,
        uploadedAt: documents.uploadedAt,
      })
      .from(documents)
      .where(and(inArray(documents.ipoId, [...rows.keys()]), inArray(documents.type, ['DRHP', 'RHP'])))
      .orderBy(documents.isActive, documents.uploadedAt, documents.id);

    // A document hosted on a third-party IPO site is not offered to a reader.
    for (const doc of publicDocuments(found)) {
      const row = rows.get(doc.ipoId);
      if (!row) continue;
      const link = {
        id: doc.id,
        title: publicDocumentTitle(doc.title),
        url: doc.url,
        fileSize: doc.fileSize,
        uploadedAt: doc.uploadedAt,
      };
      if (doc.type === 'DRHP') row.drhpDocument = link;
      else if (doc.type === 'RHP') row.rhpDocument = link;
    }
  }

  return {
    data: [...rows.values()],
    total,
    page,
    limit,
    hasMore: skip + pageIpos.length < total,
  };
}
