import {getEmarsys} from "./authenticatedService.mjs";
import Shopify from 'shopify-api-node';
import { logger, handleError } from './utils.mjs'

export async function syncedContacts(shopifyCredentials, emarsysCredentials, {
  createShopify = credentials => new Shopify(credentials),
  createEmarsys = getEmarsys,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const shopify = createShopify(shopifyCredentials);
  const store = shopifyCredentials.shopName;
  let allCustomers = [];
  let shopName = '';
  
  try {
    // Get shop name using GraphQL
    const shopQuery = `
      query {
        shop {
          name
        }
      }
    `;
    logger.info(`[${store}] Fetching shop name via GraphQL...`);
    let shopResult;
    try {
      // Passing variables forces shopify-api-node to send JSON, required by modern Admin API versions.
      shopResult = await shopify.graphql(shopQuery, {});
      shopName = shopResult.shop.name;
      logger.info(`[${store}] Shop name fetched: ${shopName}`);
    } catch (shopQueryError) {
      logger.error(`[${store}] Failed to fetch shop name via GraphQL`);
      logger.error(`[${store}] Error code: ${shopQueryError.code || 'N/A'}`);
      if (shopQueryError.response) {
        logger.error(`[${store}] Response status: ${shopQueryError.response.statusCode}`);
      }
      throw shopQueryError;
    }
    
    // Get the filter date: use customDate if provided, otherwise fall back to yesterday
    const customDate = null;
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const yesterday = d.toISOString();
    const filterDate = customDate ? new Date(customDate).toISOString() : yesterday;
    if (customDate) {
      logger.info(`[${store}] Using custom date override for filtering: ${filterDate} (raw input: ${customDate})`);
    } else {
      logger.info(`[${store}] Fetching customers updated since yesterday: ${filterDate}`);
    }
    
    // Fetch customers using GraphQL with pagination
    let hasNextPage = true;
    let cursor = null;
    let pageNumber = 0;
    
    while (hasNextPage) {
      pageNumber++;
      logger.info(`[${store}] Fetching customers page ${pageNumber} | cursor: ${cursor || 'null (first page)'}`);
      const customersQuery = `
        query ($cursor: String) {
          customers(first: 250, after: $cursor, query: "updated_at:>='${filterDate}'") {
            edges {
              node {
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
              }
              cursor
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      `;
      
      const variables = { cursor };
      let result;
      try {
        result = await shopify.graphql(customersQuery, variables);
        logger.info(`[${store}] Page ${pageNumber} fetched successfully | hasNextPage: ${result.customers.pageInfo.hasNextPage} | records on page: ${result.customers.edges.length}`);
      } catch (customersQueryError) {
        logger.error(`[${store}] Failed to fetch customers on page ${pageNumber} | cursor: ${cursor || 'null (first page)'}`);
        logger.error(`[${store}] Error code: ${customersQueryError.code || 'N/A'}`);
        if (customersQueryError.response) {
          logger.error(`[${store}] Response status: ${customersQueryError.response.statusCode}`);
        }
        throw customersQueryError;
      }
      
      const customers = result.customers.edges.map(edge => {
        const customer = edge.node;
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
      });
      
      allCustomers = allCustomers.concat(customers);
      logger.info(`[${store}] Total customers fetched so far: ${allCustomers.length}`);
      
      hasNextPage = result.customers.pageInfo.hasNextPage;
      cursor = result.customers.pageInfo.endCursor;
      logger.info(`[${store}] Next page: ${hasNextPage} | next cursor: ${cursor || 'none'}`);
    }
    logger.info(`[${store}] Finished fetching customers. Total: ${allCustomers.length}`);
  } catch (error) {
    handleError(error);
    throw error; // Rethrow the error for it to be caught in the main handler
  }
  
  if (allCustomers && allCustomers.length !== 0) {
    const initEmarsys = await createEmarsys(emarsysCredentials);
    const emarsysContacts = [];
    const emailsToDelete = new Set();
    let skippedWithoutEmail = 0;
    // Match the original subscription predicate. Missing consent is not subscribed.
    for (const customer of allCustomers) {
      if (typeof customer.email !== 'string' || !customer.email.trim()) {
        skippedWithoutEmail++;
        continue;
      }
      if (customer.email_marketing_consent.state !== 'subscribed') {
        emailsToDelete.add(customer.email.trim().toLowerCase());
      }
    }
    
    for (let customer of allCustomers) {
      if (typeof customer.email !== 'string' || !customer.email.trim()) continue;
      // A deletion wins over a duplicate subscribed row within this store batch.
      if (emailsToDelete.has(customer.email.trim().toLowerCase())) continue;
      const createdAt = new Date(customer.created_at).toISOString().replace(/T/, ' ').replace(/\..+/, '');
      const updatedAt = new Date(customer.updated_at).toISOString();
      const isSubscribed = customer.email_marketing_consent.state === 'subscribed';
      const dataContact = {
        3: customer.email,
        18538: customer.id,
        18539: createdAt,
        18540: updatedAt.replace(/T/, ' ').replace(/\..+/, ''),
        31: customer.email_marketing_consent.opt_in_level === 'single_opt_in' ? 1 : 2,
        1: customer.first_name,
        2: customer.last_name,
        10370: createdAt,
        10385: isSubscribed ? 1 : 2,
        10929: shopName,
      };
      
      switch (store) {
        case 'evisu-ap':
          dataContact["18629"] = isSubscribed; break;
        case 'evisu-eu':
          dataContact["18631"] = isSubscribed; break;
        case 'evisu-jp':
          dataContact["18635"] = isSubscribed; break;
        case 'evisu-sa':
          dataContact["18633"] = isSubscribed; break;
        case 'evisu-tw':
          dataContact["18634"] = isSubscribed; break;
        case 'evisu-us':
          dataContact["18632"] = isSubscribed; break;
        case 'evisu-hk':
        default:
          dataContact["18630"] = isSubscribed; break;
      }
      
      if (customer.first_name) dataContact["18636"] = true;
      emarsysContacts.push(dataContact);
    }
    
    const BATCH_SIZE = 1000;
    const BATCH_DELAY_MS = 1000; // 1s delay between batches to respect the 1000 req/min rate limit
    let totalSynced = 0;

    logger.info(`Starting Emarsys sync for ${emarsysContacts.length} contacts in batches of ${BATCH_SIZE}`);

    for (let i = 0; i < emarsysContacts.length; i += BATCH_SIZE) {
      const batch = emarsysContacts.slice(i, i + BATCH_SIZE);
      const batchNumber = Math.floor(i / BATCH_SIZE) + 1;
      const totalBatches = Math.ceil(emarsysContacts.length / BATCH_SIZE);

      logger.info(`Syncing batch ${batchNumber}/${totalBatches} (${batch.length} contacts)...`);

      try {
        await initEmarsys.put('/contact/?create_if_not_exists=1', {
          "key_id": "3",
          "contacts": batch
        });
        totalSynced += batch.length;
        logger.info(`Batch ${batchNumber}/${totalBatches} synced successfully. Total synced so far: ${totalSynced}`);
      } catch (e) {
        handleError(e);
        throw e;
      }

      // Avoid hitting the 1000 requests/min rate limit between batches
      if (i + BATCH_SIZE < emarsysContacts.length) {
        await sleep(BATCH_DELAY_MS);
      }
    }

    const deleteEmails = [...emailsToDelete];
    let totalDeleted = 0;
    if (emarsysContacts.length && deleteEmails.length) await sleep(BATCH_DELAY_MS);
    for (let i = 0; i < deleteEmails.length; i += BATCH_SIZE) {
      const batch = deleteEmails.slice(i, i + BATCH_SIZE);
      try {
        logger.info(`[${store}] Deleting batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(deleteEmails.length / BATCH_SIZE)} (${batch.length} contacts)`);
        const deletion = await initEmarsys.deleteContactsByEmail(batch);
        const alreadyAbsent = deletion?.alreadyAbsent || 0;
        totalDeleted += batch.length - alreadyAbsent;
        logger.info(`[${store}] Deletion batch completed: accepted=${batch.length - alreadyAbsent}, alreadyAbsent=${alreadyAbsent}`);
      } catch (error) {
        handleError(error);
        throw error;
      }
      if (i + BATCH_SIZE < deleteEmails.length) await sleep(BATCH_DELAY_MS);
    }
    logger.info(`[${store}] Emarsys sync completed: upserted=${totalSynced}, deletionRequestsAccepted=${totalDeleted}, skippedWithoutEmail=${skippedWithoutEmail}`);
    return { upserted: totalSynced, deletionRequestsAccepted: totalDeleted, skippedWithoutEmail };

  }
}
