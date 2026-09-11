import type { Comment, User } from '@prisma/client';
import { toPublicChannel } from '../../lib/serialize.js';

// Author fields joined into every comment response — public shape only.
export const commentAuthorInclude = {
  author: { select: { id: true, handle: true, displayName: true, avatarColor: true } },
} as const;

export type CommentWithAuthor = Comment & {
  author: Pick<User, 'id' | 'handle' | 'displayName' | 'avatarColor'>;
};

// Contract shape: { id, videoId, parentId, text, likeCount, replyCount,
// createdAt, edited, author, myLike }.
export function toComment(c: CommentWithAuthor, myLike: boolean) {
  return {
    id: c.id,
    videoId: c.videoId,
    parentId: c.parentId,
    text: c.text,
    likeCount: c.likeCount,
    replyCount: c.replyCount,
    createdAt: c.createdAt,
    edited: c.edited,
    author: toPublicChannel(c.author),
    myLike,
  };
}
