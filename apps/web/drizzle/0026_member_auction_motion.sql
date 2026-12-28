ALTER TABLE "guild_audit_entries" DROP CONSTRAINT "guild_audit_entries_kind_valid";--> statement-breakpoint
ALTER TABLE "guild_audit_entries" DROP CONSTRAINT "guild_audit_entries_setting_valid";--> statement-breakpoint
ALTER TABLE "auction_lots" ADD COLUMN "motion" text;--> statement-breakpoint
ALTER TABLE "guild_members" ADD COLUMN "auction_motion" text;--> statement-breakpoint
ALTER TABLE "guild_audit_entries" ADD CONSTRAINT "guild_audit_entries_kind_valid" CHECK ("guild_audit_entries"."kind" in ('riot_account_linked', 'riot_account_unlinked', 'riot_account_primary_changed', 'discord_setting_changed', 'auction_motion_changed', 'auction_seed_price_changed', 'auction_override_price_changed'));--> statement-breakpoint
ALTER TABLE "guild_audit_entries" ADD CONSTRAINT "guild_audit_entries_setting_valid" CHECK (("guild_audit_entries"."kind" = 'discord_setting_changed' and "guild_audit_entries"."setting_key" is not null and "guild_audit_entries"."setting_key" in ('operatorRoleId', 'recruitmentChannelId', 'entryChannelId', 'resultChannelId')) or ("guild_audit_entries"."kind" = 'auction_motion_changed' and "guild_audit_entries"."setting_key" is not null and "guild_audit_entries"."setting_key" = 'auctionMotion') or ("guild_audit_entries"."kind" not in ('discord_setting_changed', 'auction_motion_changed') and "guild_audit_entries"."setting_key" is null));--> statement-breakpoint
-- 기존에 전용 연출을 받던 멤버만 한 번 옮긴다. 역할이 겹치면 기존 우선순위를 적용한다.
WITH legacy(role_name, motion, priority) AS (
    VALUES ('원숭이의왕', 'monkey-king', 1),
           ('다왕', 'diamond-king', 2),
           ('카피바라', 'capybara', 3),
           ('S급', 's-class', 4)
), assigned AS (
    SELECT DISTINCT ON (m.guild_id, m.user_id) m.guild_id, m.user_id, legacy.motion
    FROM guild_members m
    JOIN users u ON u.id = m.user_id
    JOIN guild_discord_roles r ON r.guild_id = m.guild_id AND r.role_id = ANY(m.role_ids)
    JOIN legacy ON legacy.role_name = r.name
    WHERE m.synced_at IS NOT NULL AND u.public_profile AND u.withdrawn_at IS NULL
        AND r.role_id <> m.guild_id
    ORDER BY m.guild_id, m.user_id, legacy.priority
)
UPDATE guild_members m SET auction_motion = a.motion
FROM assigned a WHERE m.guild_id = a.guild_id AND m.user_id = a.user_id;
--> statement-breakpoint
-- 이미 호명된 매물도 설정 전환으로 색과 연출이 달라지지 않게 한다.
UPDATE auction_lots l SET motion = m.auction_motion
FROM scrim_participants p
JOIN scrims s ON s.id = p.scrim_id
JOIN guild_members m ON m.guild_id = s.guild_id AND m.user_id = p.user_id
WHERE l.scrim_participant_id = p.id AND l.status = 'open' AND m.auction_motion IS NOT NULL;
