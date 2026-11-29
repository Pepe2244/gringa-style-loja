import { getActiveCampaignFull } from '@/lib/campaign-service';
import CampaignBannerClient from './CampaignBannerClient';

export default async function CampaignBannerServer() {
    let camp = null;
    try {
        camp = await getActiveCampaignFull();
    } catch (err) {
        console.error('[CampaignBannerServer] Erro ao carregar campanha:', err);
        return null;
    }

    if (!camp) {
        return null;
    }

    return <CampaignBannerClient campaign={camp} />;
}
