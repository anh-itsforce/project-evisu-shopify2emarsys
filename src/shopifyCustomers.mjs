import Shopify from 'shopify-api-node';

export const CUSTOMER_FIELDS = `
                id
                email
                firstName
                lastName
                createdAt
                updatedAt
                emailMarketingConsent {
                  marketingState
                  marketingOptInLevel
                }
`;

export const createShopifyClient = credentials => new Shopify(credentials);

// A quoted search narrows results, but Shopify search is tokenized. Always
// compare returned emails as well, and inspect all pages before accepting a match.
export async function findCustomerByEmail(shopify, email, { beforePage = () => {}, maxPages = 100 } = {}) {
  const target = email.trim().toLowerCase();
  const query = `query ($cursor: String, $search: String!) {
    customers(first: 250, after: $cursor, query: $search) {
      edges { node { ${CUSTOMER_FIELDS} } }
      pageInfo { hasNextPage endCursor }
    }
  }`;
  const search = `email:"${target.replace(/[\\":()]/g, '\\$&')}"`;
  const matches = new Map();
  const cursors = new Set();
  let cursor = null;
  let pages = 0;
  do {
    beforePage();
    if (++pages > maxPages) throw new Error('Customer lookup page limit');
    const { customers } = await shopify.graphql(query, { cursor, search });
    if (!Array.isArray(customers?.edges) || typeof customers?.pageInfo?.hasNextPage !== 'boolean') {
      throw new Error('Incomplete customer response');
    }
    for (const { node } of customers.edges) {
      if (!node || typeof node.id !== 'string' || !(typeof node.email === 'string' || node.email === null)
        || !Object.hasOwn(node, 'emailMarketingConsent')) throw new Error('Incomplete customer record');
      if (node.emailMarketingConsent !== null && (typeof node.emailMarketingConsent?.marketingState !== 'string' || !node.emailMarketingConsent.marketingState)) {
        throw new Error('Incomplete customer consent');
      }
      if (node.email?.trim().toLowerCase() === target) matches.set(node.id, node);
    }
    if (!customers.pageInfo.hasNextPage) break;
    cursor = customers.pageInfo.endCursor;
    if (!cursor || cursors.has(cursor)) throw new Error('Invalid customer pagination');
    cursors.add(cursor);
  } while (true);
  if (matches.size > 1) throw new Error('Ambiguous exact email match');
  return matches.size ? normalizeCustomer([...matches.values()][0]) : null;
}

export function normalizeCustomer(customer) {
  // Convert GraphQL ID to numeric ID by extracting from gid
  const numericId = customer.id.split('/').pop();

  return {
    id: numericId,
    email: customer.email,
    first_name: customer.firstName,
    last_name: customer.lastName,
    created_at: customer.createdAt,
    updated_at: customer.updatedAt,
    email_marketing_consent: {
      state: customer.emailMarketingConsent?.marketingState?.toLowerCase() || 'not_subscribed',
      opt_in_level: customer.emailMarketingConsent?.marketingOptInLevel?.toLowerCase() || 'single_opt_in'
    }
  };
}
