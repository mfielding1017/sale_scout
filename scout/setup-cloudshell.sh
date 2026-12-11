#!/usr/bin/env bash
# One-time setup for Sale Scout auto-publishing. Run in Google Cloud Shell
# (console.cloud.google.com, the >_ button) while signed in as the project owner.
set -euo pipefail
PROJECT=sale-scout-ff2a5
REPO=mfielding1017/sale_scout
SA=github-deploy@$PROJECT.iam.gserviceaccount.com
gcloud config set project "$PROJECT" >/dev/null

echo "1/4  Turning on the Google services the app needs..."
gcloud services enable cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com \
  eventarc.googleapis.com firebasehosting.googleapis.com firebaseextensions.googleapis.com \
  cloudbilling.googleapis.com cloudresourcemanager.googleapis.com iam.googleapis.com >/dev/null

echo "2/4  Creating the robot account GitHub uses to publish..."
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create github-deploy --display-name "GitHub deploy (Sale Scout)" >/dev/null
for ROLE in roles/editor roles/firebase.admin roles/secretmanager.admin roles/iam.serviceAccountUser roles/cloudfunctions.admin roles/run.admin; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role "$ROLE" --condition=None >/dev/null
done

echo "3/4  Connecting to GitHub (follow the sign-in steps it shows)..."
gh auth status >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web
KEY="$(mktemp)"
gcloud iam service-accounts keys create "$KEY" --iam-account "$SA" >/dev/null
gh secret set FIREBASE_SERVICE_ACCOUNT_SALE_SCOUT -R "$REPO" < "$KEY"
rm -f "$KEY"

echo "4/4  Paste your SerpAPI key (from the Render dashboard > sale-scout-api > Environment > SERPAPI_KEY), then press Enter:"
read -rs SERP
printf '%s' "$SERP" | gh secret set SERPAPI_KEY -R "$REPO"
unset SERP

gh workflow run deploy-scout.yml -R "$REPO" && echo
echo "Done. Publishing has started: https://github.com/$REPO/actions"
echo "The app will be live at https://$PROJECT.web.app in about 5 minutes."
