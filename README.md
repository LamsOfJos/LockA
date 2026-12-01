# LockA Medical Passport

LockA is a patient and provider portal prototype for managing health-passport profiles, medical-record metadata, and consent requests. Pi Network is the app platform: users authenticate through the Pi Browser SDK, and the backend verifies Pi access tokens with the Pi Platform API.

Pi provides app authentication and platform services. Health data remains in the application layer and is not written to a public blockchain.

## Pi authentication

The client loads `https://sdk.minepi.com/pi-sdk.js` and initializes Pi SDK 2.0 in Production mode. `Pi.authenticate(['username'])` provides an access token, which is sent to the LockA API. The API verifies it with `GET https://api.minepi.com/v2/me` before returning the trusted Pi UID and username.

Set `PI_PLATFORM_API_URL` to `https://api.minepi.com/v2` for the API. The app's Server API Key is not required for user authentication; it must stay server-side if a future Pi feature such as payments requires it. Never put Pi secrets in the client or commit them.

## Development

Run the API and client in separate terminals:

```sh
cd server
npm install
npm run dev
```

```sh
cd client
npm install
npm run dev
```

The Vite client runs at `http://localhost:5173`; the API defaults to `http://localhost:4000`. Set `VITE_API_URL` if the API is hosted elsewhere. Set the API's `CORS_ORIGIN` to the deployed frontend origin for production. Pi authentication requires opening the registered app in Pi Browser.

## Current prototype limits

- Patient, provider, record, and consent workflows still use a browser-local prototype store. They are not backed by the API or shared across devices, and should not be used for real patient data.
- The backend verifies Pi identity and issues a LockA JWT, but the client prototype currently uses the verified UID for local workflows.
- Pi payments are not implemented. A payment plan and trusted server-side payment flow need to be agreed before adding them.
- The selected app network is Production (Mainnet). Production registration requires Pi Developer authorization, then a public HTTPS deployment and domain ownership verification before a Pi Browser URL can be issued.

## Stack

- React and Vite client
- Fastify TypeScript API
- Pi Network SDK 2.0 authentication
- PostgreSQL, encrypted vault, audit, and notification service scaffolding
