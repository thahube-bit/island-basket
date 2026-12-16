# Island Basket

A single-island storefront and owner dashboard for Cloudflare Workers. Prices are in MVR. Inventory, orders and payment slips persist in the Worker's SQLite-backed Durable Object. The Worker checks order ownership before returning a slip. Uploads are stored in small database chunks.

## Cloudflare deployment

Use the Worker named `island-basket`, the repository root, and the `main` branch. Leave the build command blank and use `npx wrangler deploy` as the deployment command. The first migration creates the SQLite-backed Shop class. The app starts with an empty catalog and no bank account details.

In the Worker's **Settings → Variables and Secrets**, add `SHOP_OWNER_EMAIL` and `SHOP_OWNER_PASSWORD` as runtime secrets. Set a unique password of at least 12 characters. Sign in with those details to create the first owner account. These values initialize the account once. Changing the variables later does not reset an existing owner's password. Keep these values out of GitHub and build logs.

Open **Owner → Settings** to enter the shop name, bank account, support contact, and delivery or pickup options. Then open **Inventory** to add your products and opening quantities. Checkout remains unavailable until bank details are configured.

## Recover an existing owner account

Add `SHOP_OWNER_RESET_PASSWORD` as a Production runtime secret with a fresh password of at least 12 characters, then deploy. Sign in using the configured owner email and that password. The first matching sign-in replaces the saved owner password and signs out older sessions. Remove the recovery secret after signing in. The replacement password stays active.

## Order flow

Customers can shop without an account. At checkout they enter their name, mobile number, optional email, and delivery address if applicable. Guest orders appear under **My orders** in the same browser. Checkout reserves stock. A customer uploads a bank-transfer slip and the owner compares it with the incoming credit. Approval records the bank transaction reference and deducts the stock in the same database transaction. An unpaid order's reservation expires on the next API request after its deadline. Orders under payment review keep their reservations.

## Local preview

Supply the same two variables in an ignored `.dev.vars` file, then run `npx wrangler dev` from the repository root. Local preview uses a separate database. The owner receives customer password-reset requests through the shop's support contact and can generate one-time codes from **Owner → Settings**.
