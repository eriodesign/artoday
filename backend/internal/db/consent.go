package db

// TalentConsentSQL is shared by the picker, generation, private files and the sweeper.
// Missing or invalid consent must never be treated as a non-expiring confirmation.
const TalentConsentSQL = `(source <> 'real' OR (
    COALESCE(JSON_TYPE(JSON_EXTRACT(consent_json, '$.third_party_ai_processing')) = 'BOOLEAN'
        AND JSON_EXTRACT(consent_json, '$.third_party_ai_processing') = TRUE, FALSE)
    AND IF(consent_expires_at IS NULL,
        COALESCE(JSON_UNQUOTE(JSON_EXTRACT(consent_json, '$.expires_at')), '') = '',
        consent_expires_at > NOW())
))`
