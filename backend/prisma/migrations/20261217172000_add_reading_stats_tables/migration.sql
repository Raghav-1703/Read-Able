-- CreateTable
CREATE TABLE "UserReadingGoal" (
    "id" SERIAL NOT NULL,
    "dailyGoalMinutes" INTEGER NOT NULL DEFAULT 50,
    "userId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserReadingGoal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyReadingActivity" (
    "id" SERIAL NOT NULL,
    "date" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL DEFAULT 0,
    "userId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyReadingActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserReadingGoal_userId_key" ON "UserReadingGoal"("userId");

-- CreateIndex
CREATE INDEX "DailyReadingActivity_userId_date_idx" ON "DailyReadingActivity"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "DailyReadingActivity_userId_date_key" ON "DailyReadingActivity"("userId", "date");

-- AddForeignKey
ALTER TABLE "UserReadingGoal" ADD CONSTRAINT "UserReadingGoal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyReadingActivity" ADD CONSTRAINT "DailyReadingActivity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
